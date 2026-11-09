const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { candidatos, ranqueamentos } = require('../database/init');
const { extrairCurriculo } = require('./extrair');
const limite = require('./limite');
const descartados = require('./descartados');

const PASTA_UPLOADS = path.join(__dirname, '..', 'public', 'uploads');

// ===== Fila global de extração por IA =====
// O provedor limita requisições por minuto — uma varredura com dezenas de currículos não
// pode disparar tudo junto. Aqui vira UM de cada vez, com respiro entre eles e
// re-tentativa com espera quando a API devolve rate limit.
const ESPACO_MS = 2500;   // ~24 extrações/min no máximo
const TENTATIVAS = 3;
let filaIA = Promise.resolve();

function extrairNaFila(caminho, mimetype) {
  const proximo = filaIA.then(async () => {
    // Trava de limite diário — checada na hora da leitura (já serializada pela fila).
    if (!limite.podeProcessar()) {
      const e = new Error(`Limite diário de leitura atingido (${limite.LIMITE}/dia). Este currículo será lido amanhã.`);
      e.limiteDiario = true;
      throw e;
    }
    let ultimoErro;
    for (let t = 1; t <= TENTATIVAS; t++) {
      try {
        const dados = await extrairCurriculo(caminho, mimetype);
        limite.registrar(); // conta a leitura bem-sucedida no total do dia
        await new Promise(r => setTimeout(r, ESPACO_MS));
        return dados;
      } catch (e) {
        ultimoErro = e;
        const rate = /rate|429|too many|quota|overload/i.test(e.message || '');
        if (!rate || t === TENTATIVAS) break;
        const espera = 20000 * t; // 20s, 40s…
        console.log(`[ia] rate limit do provedor — aguardando ${espera / 1000}s (tentativa ${t}/${TENTATIVAS}).`);
        await new Promise(r => setTimeout(r, espera));
      }
    }
    await new Promise(r => setTimeout(r, ESPACO_MS));
    throw ultimoErro;
  });
  filaIA = proximo.catch(() => {}); // erro de um item não trava a fila dos próximos
  return proximo;
}

// Nome normalizado (sem acento/maiúsculas/espaços duplicados) para comparar candidatos.
function normNome(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buscar(query) {
  return new Promise((resolve, reject) => candidatos.find(query, (e, d) => (e ? reject(e) : resolve(d))));
}
function remover(colecao, query) {
  return new Promise((resolve, reject) => colecao.remove(query, { multi: true }, (e, n) => (e ? reject(e) : resolve(n))));
}

// ===== Falha de INFRA x arquivo ruim =====
// Nem toda extração que falha é culpa do arquivo. Se a IA está fora do ar (modelo removido
// do provedor, chave inválida ou ausente, rate limit, timeout de rede), o currículo pode
// estar perfeito — só não deu para ler AGORA. Apagar nesse caso é perda definitiva (basta
// o provedor aposentar o modelo configurado para toda leitura voltar 404).
// Falha de ARQUIVO (PDF escaneado, Word vazio, XRef corrompido, conta sem visão) continua
// sendo descarte — aí o arquivo não vira perfil nem com a IA no ar.
// As duas primeiras alternativas são as mensagens que o próprio services/ia.js lança
// quando não há chave configurada ou quando a cadeia inteira de providers falhou.
const PADRAO_INFRA = /nenhuma api de ia|todas as apis de ia|404|model_not_found|does not exist|401|403|invalid.?api.?key|429|rate.?limit|quota|overload|50\d\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up|fetch failed|timeout/i;
function ehFalhaDeInfra(e) {
  return PADRAO_INFRA.test((e && e.message) || '');
}

// ===== Descarte de currículo não lido =====
// Arquivo que a IA não conseguiu ler não serve para nada no banco: vira uma linha
// "Falha na extração" sem nome, sem contato e sem dado nenhum. Em vez de acumular,
// o sistema APAGA (registro + ranqueamentos + arquivo em disco) e só guarda a contagem
// e o motivo em data/descartados.json, que alimenta a barra do painel.
// ATENÇÃO: é destrutivo e definitivo — o currículo não pode mais ser reprocessado.
// Fica de fora quem está apenas AGUARDANDO o limite diário (não é falha; é fila).
async function descartarCurriculo(doc, motivo) {
  try { if (doc.arquivo) fs.unlinkSync(path.join(PASTA_UPLOADS, doc.arquivo)); } catch (_) { /* arquivo já sumiu */ }
  try { await remover(ranqueamentos, { candidato_id: doc._id }); } catch (_) {}
  try { await remover(candidatos, { _id: doc._id }); }
  catch (e) { console.error('[descarte] falha ao remover o registro:', e.message); }
  const total = descartados.registrar({
    motivo, arquivo: doc.arquivo, origem: doc.origem, contato: doc.contato_origem
  });
  console.log(`[descarte] ${doc.arquivo || '(sem arquivo)'} (${doc.origem || 'upload'}) apagado — ${descartados.resumirMotivo(motivo)} · ${total} descartado(s) no total.`);
  return total;
}

// Limpeza dos currículos que JÁ estavam marcados como falha antes desta regra existir
// (e de qualquer resto que escape depois). Chamada uma vez no boot, em server.js.
// Só pega quem não foi processado E tem erro — quem está na fila ou aguardando o
// limite diário fica intacto.
async function limparNaoProcessados() {
  const inicioBoot = new Date(); // fronteira: nada que chegar DEPOIS daqui é tocado
  const lista = await buscar({ processado: { $ne: true } });
  const falhos = (lista || []).filter(c => {
    if (c.aguardando_limite) return false; // fila legítima: será lido quando o limite virar
    if (c.aguardando_ia) return false;     // IA estava fora do ar: espera, não é lixo
    if (c.erro) return true;               // falhou de vez
    // Sem erro e sem dados = a extração morreu junto com o processo anterior; esse
    // registro ficaria "Processando…" para sempre. Só os anteriores a este boot —
    // currículo que acabou de chegar está sendo lido agora.
    return new Date(c.recebido_em || 0) < inicioBoot;
  });
  for (const c of falhos) {
    try { await descartarCurriculo(c, c.erro || 'Extração interrompida (servidor reiniciado) — currículo nunca foi lido.'); }
    catch (e) { console.error('[descarte] falha ao limpar', c._id, '-', e.message); }
  }
  if (falhos.length) console.log(`[descarte] limpeza inicial: ${falhos.length} currículo(s) não lido(s) apagado(s).`);
  return falhos.length;
}

// Mesmo candidato enviado 2x: mantém o currículo mais recente e apaga os antigos
// (registro, ranqueamentos e o arquivo em disco).
async function removerDuplicatasPorNome(nome) {
  const alvo = normNome(nome);
  if (!alvo || alvo === 'sem nome') return 0;
  const mesmoNome = (await buscar({ processado: true })).filter(c => normNome(c.nome) === alvo);
  if (mesmoNome.length <= 1) return 0;
  mesmoNome.sort((a, b) => new Date(b.recebido_em) - new Date(a.recebido_em)); // mais novo primeiro
  const remover_ = mesmoNome.slice(1); // tudo menos o mais recente
  for (const c of remover_) {
    try { if (c.arquivo) fs.unlinkSync(path.join(PASTA_UPLOADS, c.arquivo)); } catch (_) { /* arquivo já sumiu */ }
    await remover(ranqueamentos, { candidato_id: c._id });
  }
  await remover(candidatos, { _id: { $in: remover_.map(c => c._id) } });
  return remover_.length;
}

// Fluxo comum a todos os canais (upload, e-mail, WhatsApp):
// grava como "Novo", tenta extrair com a IA e atualiza. Nunca lança para o chamador.
async function processarCurriculo({ arquivo, mimetype, origem, contato }) {
  const doc = {
    _id: uuidv4(),
    origem: origem || 'upload',
    contato_origem: contato || '',
    arquivo, mimetype,
    status: 'Novo',
    processado: false,
    erro: null,
    dados: null,
    nome: 'Processando...',
    recebido_em: new Date(),
    atualizado_em: new Date()
  };

  await new Promise((resolve, reject) =>
    candidatos.insert(doc, (err) => (err ? reject(err) : resolve()))
  );

  try {
    const dados = await extrairNaFila(path.join(PASTA_UPLOADS, arquivo), mimetype);
    await atualizar(doc._id, {
      dados, nome: dados.nome || 'Sem nome', processado: true,
      erro: null, aguardando_limite: false, aguardando_ia: false, atualizado_em: new Date()
    });
    try {
      const n = await removerDuplicatasPorNome(dados.nome);
      if (n) console.log(`[dedup] "${dados.nome}": ${n} currículo(s) antigo(s) substituído(s) pelo mais recente.`);
    } catch (e) { console.error('[dedup] falha ao deduplicar:', e.message); }
  } catch (e) {
    // Limite diário: NÃO é falha — fica na fila (sem erro) para ser lido amanhã.
    if (e.limiteDiario) {
      await atualizar(doc._id, {
        erro: null, nome: 'Aguardando limite diário', aguardando_limite: true,
        processado: false, atualizado_em: new Date()
      });
      return doc._id;
    }
    // IA fora do ar / sem chave: NÃO é falha do arquivo. Fica parado esperando, igual ao
    // limite diário — quando a IA voltar, "Reprocessar" na tela do RH lê de novo.
    if (ehFalhaDeInfra(e)) {
      console.log(`[espera] ${arquivo} guardado — IA indisponível: ${e.message}`);
      await atualizar(doc._id, {
        erro: null, nome: 'Aguardando IA', aguardando_ia: true,
        motivo_espera: String(e.message || '').slice(0, 200),
        processado: false, atualizado_em: new Date()
      });
      return doc._id;
    }
    // Falha do próprio arquivo (PDF escaneado, corrompido, formato não suportado):
    // não vira perfil nenhum nem com a IA no ar — apaga e conta no descarte.
    await descartarCurriculo(doc, e.message || 'Falha ao processar.');
  }
  return doc._id;
}

function atualizar(id, campos) {
  return new Promise((resolve, reject) =>
    candidatos.update({ _id: id }, { $set: campos }, {}, (err) => (err ? reject(err) : resolve()))
  );
}

module.exports = { processarCurriculo, extrairNaFila, descartarCurriculo, limparNaoProcessados, ehFalhaDeInfra, PASTA_UPLOADS };
