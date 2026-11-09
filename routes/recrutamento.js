const express = require('express');
const router = express.Router();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const { candidatos, vagas, ranqueamentos } = require('../database/init');
const { processarCurriculo, extrairNaFila, descartarCurriculo, ehFalhaDeInfra } = require('../services/processar');
const descartados = require('../services/descartados');
const { ranquear } = require('../services/ranquear');
const { salvarEnv } = require('../services/configuracao');
const ia = require('../services/ia');
const iaConfig = require('../services/ia-config');
const { BASE_INSTRUCOES } = require('../services/ranquear');
const busca = require('../services/busca');
const sexoSvc = require('../services/sexo');
const discSvc = require('../services/disc');
const limite = require('../services/limite');
const whatsModule = require('../ingest/whatsapp-baileys');

function requerRHouTI(req, res, next) {
  const u = req.session && req.session.usuario;
  if (u && config.SETORES_RECRUTAMENTO.includes(u.setor)) return next();
  res.status(403).json({ erro: 'Acesso restrito ao RH e à TI.' });
}
function requerTI(req, res, next) {
  const u = req.session && req.session.usuario;
  if (u && u.setor === 'TI') return next();
  res.status(403).json({ erro: 'Apenas o TI pode configurar.' });
}
// Mesma checagem, mas como pergunta (não como barreira): rotas liberadas para RH+TI usam
// para decidir o que devolve em cada campo.
function ehTIreq(req) {
  const u = req.session && req.session.usuario;
  return !!(u && u.setor === 'TI');
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, path.join(__dirname, '../public/uploads')),
  filename: (req, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).substr(2, 6)}${path.extname(file.originalname).toLowerCase()}`)
});
const upload = multer({
  storage,
  limits: { fileSize: config.TAMANHO_MAX },
  fileFilter: (req, file, cb) => config.MIMES_ACEITOS.test(file.mimetype) ? cb(null, true) : cb(new Error('Envie PDF ou imagem (JPG/PNG/WEBP).'))
});

// ===== Dashboard =====
// Escolaridade: usa o campo extraído pela IA; currículos antigos caem na heurística
// sobre formacoes[].nivel/curso. Fora da escala = 'Não informado'.
function nivelEscolaridade(c) {
  const d = c.dados || {};
  if (config.ESCOLARIDADES.includes(d.escolaridade)) return d.escolaridade;
  const txt = [d.escolaridade, ...(d.formacoes || []).map(f => `${f.nivel || ''} ${f.curso || ''}`)].join(' ').toLowerCase();
  if (/p[oó]s|mba|especializa|mestrado|doutorado|lato|stricto/.test(txt)) return 'Pós-graduação';
  if (/superior|gradua|bacharel|licenciatura|tecn[oó]log|engenharia|faculdade|universi/.test(txt)) return 'Superior';
  if (/t[eé]cnico|senai|senac|profissionalizante/.test(txt)) return 'Técnico';
  if (/m[eé]dio|colegial|segundo grau|2º grau/.test(txt)) return 'Médio';
  if (/fundamental|primeiro grau|1º grau|prim[aá]rio/.test(txt)) return 'Fundamental';
  return 'Não informado';
}

// Cidade é texto livre vindo da IA — o mesmo lugar chega grafado de várias formas
// ("Vitória", "Vitoria", "VITORIA", "Centro, Vitória - ES"). Para o filtro não
// virar uma lista fragmentada, comparamos por uma CHAVE canônica: sem UF no fim, só o
// último trecho antes da vírgula (descarta bairro), sem acento, sem pontuação e em caixa
// alta. O rótulo mostrado ao usuário continua sendo a grafia real mais comum.
// Limite conhecido: abreviações não são expandidas — "S. J. Pinhais" não casa com
// "São José dos Pinhais" (precisaria de uma tabela de municípios).
const CIDADE_SEM = '__sem__'; // opção "sem cidade informada"
function chaveCidade(v) {
  let s = String(v || '').trim();
  if (!s) return '';
  s = s.replace(/[,\/\-–]\s*[A-Za-z]{2}\.?\s*$/, ''); // tira UF final: ", RS" "- RS" "/SP"
  s = s.split(',').pop();                             // "Bairro, Cidade" -> "Cidade"
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z\s]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

// Monta as opções do filtro de cidade a partir dos currículos analisados (não há lista
// fixa como em setor/escolaridade). Ordenado por nome; a contagem vai junto no rótulo.
function opcoesCidade(analisados) {
  const porChave = {};
  let sem = 0;
  analisados.forEach(c => {
    const bruto = ((c.dados || {}).cidade || '').trim();
    const k = chaveCidade(bruto);
    if (!k) { sem++; return; }
    const e = porChave[k] || (porChave[k] = { valor: k, n: 0, grafias: {} });
    e.n++;
    e.grafias[bruto] = (e.grafias[bruto] || 0) + 1;
  });
  const lista = Object.values(porChave).map(e => ({
    valor: e.valor,
    // Grafia mais frequente vira o rótulo (desempate: a primeira encontrada).
    rotulo: Object.entries(e.grafias).sort((a, b) => b[1] - a[1])[0][0],
    n: e.n
  })).sort((a, b) => a.rotulo.localeCompare(b.rotulo, 'pt-BR'));
  if (sem) lista.push({ valor: CIDADE_SEM, rotulo: 'Sem cidade informada', n: sem });
  return lista;
}

// Sexo: declarado no currículo quando a IA acha (services/extrair.js) e, quando o campo
// não veio preenchido, estimado pelo primeiro nome (services/sexo.js). O estimado é PALPITE e erra em nome neutro/estrangeiro/abreviado.
const SEXO_SEM = '__sem__';
const SEXO_ROTULO = { F: 'Feminino', M: 'Masculino' };
function sexoDe(c) {
  return sexoSvc.classificar(c.dados, c.nome).sexo;
}
function opcoesSexo(analisados) {
  const cont = { F: 0, M: 0, sem: 0 };
  analisados.forEach(c => { const s = sexoDe(c); if (s) cont[s]++; else cont.sem++; });
  const lista = [];
  ['F', 'M'].forEach(s => { if (cont[s]) lista.push({ valor: s, rotulo: SEXO_ROTULO[s], n: cont[s] }); });
  if (cont.sem) lista.push({ valor: SEXO_SEM, rotulo: 'Não informado', n: cont.sem });
  return lista;
}

// ===== Perfil DISC (estimado) =====
// Só entra na contagem quem já teve o perfil gerado — a análise é sob demanda, então a
// maioria dos candidatos não tem. A opção "Sem análise" é justamente a fila de trabalho
// do RH: quem ainda falta olhar.
const DISC_SEM = '__sem__';
function discDe(c) {
  return (c.disc && c.disc.perfil) || '';
}
function opcoesDisc(analisados) {
  const cont = { D: 0, I: 0, S: 0, C: 0, sem: 0 };
  analisados.forEach(c => { const p = discDe(c); if (cont[p] != null && p) cont[p]++; else cont.sem++; });
  const lista = [];
  discSvc.FATORES.forEach(f => { if (cont[f]) lista.push({ valor: f, rotulo: `${f} · ${discSvc.NOMES[f]}`, n: cont[f] }); });
  if (cont.sem) lista.push({ valor: DISC_SEM, rotulo: 'Sem análise', n: cont.sem });
  return lista;
}

// Filtros compartilhados entre dashboard e lista de candidatos.
// Faixas etárias fixas; idade 0 = não informada (fica de fora quando o filtro de idade está ativo).
const FAIXAS_IDADE = { 'ate25': [1, 25], '26-35': [26, 35], '36-45': [36, 45], '46+': [46, 200] };
function aplicarFiltros(lista, q) {
  let l = lista;
  if (q.setor) l = l.filter(c => (c.dados || {}).setor === q.setor);
  if (q.escolaridade) l = l.filter(c => nivelEscolaridade(c) === q.escolaridade);
  if (q.cidade) {
    const alvo = String(q.cidade);
    l = alvo === CIDADE_SEM
      ? l.filter(c => !chaveCidade((c.dados || {}).cidade))
      : l.filter(c => chaveCidade((c.dados || {}).cidade) === alvo);
  }
  if (q.sexo) {
    const alvo = String(q.sexo).toUpperCase();
    l = alvo === SEXO_SEM.toUpperCase() ? l.filter(c => !sexoDe(c)) : l.filter(c => sexoDe(c) === alvo);
  }
  if (q.disc) {
    const alvo = String(q.disc).toUpperCase();
    l = alvo === DISC_SEM.toUpperCase() ? l.filter(c => !discDe(c)) : l.filter(c => discDe(c) === alvo);
  }
  if (q.faixa && FAIXAS_IDADE[q.faixa]) {
    const [min, max] = FAIXAS_IDADE[q.faixa];
    l = l.filter(c => { const i = parseInt((c.dados || {}).idade, 10) || 0; return i >= min && i <= max; });
  }
  return l;
}

router.get('/dashboard', requerRHouTI, (req, res) => {
  candidatos.find({}, (err, lista) => {
    if (err) return res.status(500).json({ erro: 'Erro interno.' });
    lista = lista || [];
    const analisados = lista.filter(c => c.processado);
    const falhas = lista.filter(c => !c.processado && c.erro);
    const filtroAtivo = !!(req.query.setor || req.query.escolaridade || req.query.faixa || req.query.cidade || req.query.sexo || req.query.disc);
    const filtrados = filtroAtivo ? aplicarFiltros(analisados, req.query) : analisados;

    const porEscolaridade = {};
    [...config.ESCOLARIDADES, 'Não informado'].forEach(n => { porEscolaridade[n] = 0; });
    filtrados.forEach(c => { porEscolaridade[nivelEscolaridade(c)]++; });

    const porSetor = {};
    filtrados.forEach(c => {
      const s = (c.dados && config.SETORES_CURRICULO.includes(c.dados.setor)) ? c.dados.setor : 'Não informado';
      porSetor[s] = (porSetor[s] || 0) + 1;
    });

    vagas.count({ status: 'Aberta' }, (e2, vagasAbertas) => {
      res.json({
        total: lista.length,
        analisados: analisados.length,
        pendentes: lista.length - analisados.length - falhas.length,
        falhas: falhas.length,
        reprocessaveis: lista.filter(c => c.arquivo).length,
        vagas_abertas: vagasAbertas || 0,
        filtro: { ativo: filtroAtivo, n: filtrados.length },
        limite: limite.estado(),
        // Currículos apagados por não terem sido lidos (total acumulado + motivos).
        // Alimenta SÓ o card "Taxa de análise da IA", que é exclusivo da TI — por isso
        // nem sai do servidor para o RH (esconder só no CSS deixaria o dado no /dashboard).
        descartados: ehTIreq(req) ? descartados.estado() : undefined,
        lote: { ativo: lote.ativo, total: lote.total, feitos: lote.feitos, falhas: lote.falhas },
        por_escolaridade: porEscolaridade,
        por_setor: porSetor,
        // cidades sai de TODOS os analisados (não dos filtrados): senão, ao escolher uma
        // cidade o próprio select ficaria com uma opção só e travaria a troca.
        opcoes: { setores: config.SETORES_CURRICULO, escolaridades: config.ESCOLARIDADES, cidades: opcoesCidade(analisados), sexos: opcoesSexo(analisados), disc: opcoesDisc(analisados) }
      });
    });
  });
});

// Reprocessa TODOS os currículos em segundo plano (um por vez, p/ não estourar o limite do provedor).
// Estado do lote é exposto no /dashboard para a tela acompanhar o progresso.
const lote = { ativo: false, total: 0, feitos: 0, falhas: 0 };
router.post('/candidatos/reprocessar-todos', requerTI, (req, res) => {
  if (lote.ativo) return res.status(409).json({ erro: 'Já existe um reprocessamento em andamento — aguarde terminar.' });
  // quantidade: nº de currículos a reprocessar (os mais recentes primeiro). Ausente/0 = todos (compat).
  const qtdPedida = parseInt(req.body && req.body.quantidade, 10);
  lote.ativo = true; // reserva SÍNCRONA, antes do callback — dois cliques simultâneos não passam ambos do 409
  candidatos.find({}).sort({ recebido_em: -1 }).exec((err, lista) => {
    if (err) { lote.ativo = false; return res.status(500).json({ erro: 'Erro interno.' }); }
    lista = (lista || []).filter(c => c.arquivo);
    if (Number.isFinite(qtdPedida) && qtdPedida > 0) lista = lista.slice(0, qtdPedida);
    if (!lista.length) { lote.ativo = false; return res.status(400).json({ erro: 'Nenhum currículo para reprocessar.' }); }
    lote.total = lista.length; lote.feitos = 0; lote.falhas = 0;
    res.json({ sucesso: true, total: lista.length });
    (async () => {
      try {
        for (const c of lista) {
          try {
            const dados = await extrairNaFila(path.join(__dirname, '../public/uploads', c.arquivo), c.mimetype);
            await new Promise(r => candidatos.update({ _id: c._id }, { $set: { dados, nome: dados.nome || 'Sem nome', processado: true, erro: null, atualizado_em: new Date() } }, {}, r));
          } catch (e) {
            if (e.limiteDiario) { console.log(`[recrutamento] limite diário (${limite.LIMITE}/dia) atingido — reprocessamento pausado.`); break; }
            // IA fora do ar (sem chave, modelo removido, rate limit, rede): não adianta
            // seguir o lote inteiro colecionando a mesma falha — e, principalmente, NÃO
            // se apaga currículo por causa disso. Pausa igual ao limite diário.
            if (ehFalhaDeInfra(e)) { console.log(`[recrutamento] IA indisponível — reprocessamento pausado, nada foi apagado: ${e.message}`); break; }
            lote.falhas++;
            // Quem NUNCA foi lido e falhou de novo é apagado (registro + arquivo).
            // Quem já tinha dados extraídos fica — só anota o erro da última tentativa,
            // para uma falha pontual da IA não destruir um perfil bom.
            try {
              if (!c.processado) await descartarCurriculo(c, e.message || 'Falha ao reprocessar.');
              else await new Promise(r => candidatos.update({ _id: c._id }, { $set: { erro: e.message, atualizado_em: new Date() } }, {}, r));
            } catch (_) {}
          }
          lote.feitos++;
        }
        console.log(`[recrutamento] reprocessamento em lote concluído: ${lote.feitos - lote.falhas} ok, ${lote.falhas} falha(s).`);
      } catch (e) {
        console.error('[recrutamento] lote abortou:', e.message);
      } finally {
        lote.ativo = false; // nunca fica presa — mesmo se algo estourar fora do try interno
      }
    })();
  });
});

router.post('/candidatos/upload', requerRHouTI, upload.array('curriculos', 20), (req, res) => {
  if (!req.files || !req.files.length) return res.status(400).json({ erro: 'Nenhum arquivo enviado.' });
  for (const f of req.files) processarCurriculo({ arquivo: f.filename, mimetype: f.mimetype, origem: 'upload' }).catch(() => {});
  res.json({ sucesso: true, recebidos: req.files.length });
});

router.get('/candidatos', requerRHouTI, (req, res) => {
  const q = busca.normalizar(req.query.q || '');
  candidatos.find({}).sort({ recebido_em: -1 }).exec((err, lista) => {
    if (err) return res.status(500).json({ erro: 'Erro interno.' });
    let itens = q ? (lista || []).filter(c => {
      const d = c.dados || {};
      const alvo = [c.nome, d.email, d.telefone, d.cargo_pretendido, d.cidade, d.resumo, (d.habilidades||[]).join(' '), (d.idiomas||[]).join(' '), (d.experiencias||[]).map(e => `${e.cargo} ${e.empresa}`).join(' ')].join(' ').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      return alvo.includes(q);
    }) : (lista || []);
    // Mesmos filtros do dashboard (setor / escolaridade / cidade / sexo / DISC / faixa etária).
    if (req.query.setor || req.query.escolaridade || req.query.faixa || req.query.cidade || req.query.sexo || req.query.disc) itens = aplicarFiltros(itens, req.query);
    res.json(itens.map(resumir));
  });
});

router.get('/busca', requerRHouTI, (req, res) => {
  const termo = (req.query.q || '').toString();
  const limite = Math.min(20, Math.max(1, parseInt(req.query.limite, 10) || 6));
  // q vazio ou < 2 chars: devolve listas vazias (o front chama enquanto digita).
  if (!busca.termosBusca(termo).length) {
    return res.json({ termos: [], total_candidatos: 0, candidatos: [], vagas: [], habilidades: [] });
  }
  candidatos.find({}).exec((errC, lista) => {
    if (errC) return res.status(500).json({ erro: 'Erro interno.' });
    vagas.find({}).exec((errV, vs) => {
      if (errV) return res.status(500).json({ erro: 'Erro interno.' });
      // Conta triagens por vaga para o campo `triados`.
      ranqueamentos.find({}).exec((errR, rks) => {
        const triadosPorVaga = {};
        (rks || []).forEach(r => { triadosPorVaga[r.vaga_id] = (triadosPorVaga[r.vaga_id] || 0) + 1; });
        const out = buscarSeguro(termo, lista || [], vs || [], triadosPorVaga, limite);
        res.json(out);
      });
    });
  });
});

function buscarSeguro(termo, lista, vs, triadosPorVaga, limite) {
  try {
    return busca.buscar(termo, { candidatos: lista, vagas: vs, triadosPorVaga }, limite);
  } catch (e) {
    console.error('[busca] falha:', e.message);
    return { termos: busca.termosBusca(termo), total_candidatos: 0, candidatos: [], vagas: [], habilidades: [], erro: 'falha na busca' };
  }
}

router.get('/candidatos/:id', requerRHouTI, (req, res) => {
  candidatos.findOne({ _id: req.params.id }, (err, c) => {
    if (err || !c) return res.status(404).json({ erro: 'Candidato não encontrado.' });
    // O sexo nem sempre está gravado em dados.sexo (só quando o currículo declara).
    // Vai junto já resolvido — com a ORIGEM, para a tela poder dizer
    // quando é declarado pelo currículo e quando é estimado pelo nome.
    res.json({ ...c, sexo_info: sexoSvc.classificar(c.dados, c.nome) });
  });
});

// Avaliações do candidato nas triagens (perfil): nota/recomendação por vaga.
// Auto-limpeza: notas de vagas que não existem mais somem da resposta E do banco
// (cobre os órfãos criados antes do DELETE de vaga passar a limpar os ranqueamentos).
router.get('/candidatos/:id/avaliacoes', requerRHouTI, (req, res) => {
  ranqueamentos.find({ candidato_id: req.params.id }).sort({ triado_em: -1 }).exec((err, notas) => {
    if (err) return res.status(500).json({ erro: 'Erro.' });
    if (!notas || !notas.length) return res.json([]);
    vagas.find({}, (e2, vs) => {
      const porId = {}; (vs || []).forEach(v => { porId[v._id] = v; });
      const orfas = notas.filter(n => !porId[n.vaga_id]).map(n => n._id);
      if (orfas.length) ranqueamentos.remove({ _id: { $in: orfas } }, { multi: true }, () => {});
      res.json(notas.filter(n => porId[n.vaga_id]).map(n => ({
        vaga_id: n.vaga_id,
        vaga: porId[n.vaga_id].titulo,
        nota: n.nota, recomendacao: n.recomendacao, resumo: n.resumo,
        pontos_fortes: n.pontos_fortes || [], lacunas: n.lacunas || [], triado_em: n.triado_em
      })));
    });
  });
});

// ===== Perfil DISC estimado =====
// SOB DEMANDA (botão no perfil), nunca automático na chegada do currículo: cada análise
// gasta uma chamada de IA e o teto do provedor é por conta/dia — não vale queimar cota com
// candidato que ninguém abriu. O resultado fica gravado em candidatos.disc e é reusado;
// ?refazer=1 força uma leitura nova.
router.post('/candidatos/:id/disc', requerRHouTI, (req, res) => {
  candidatos.findOne({ _id: req.params.id }, async (err, c) => {
    if (err || !c) return res.status(404).json({ erro: 'Candidato não encontrado.' });
    if (!c.processado) return res.status(400).json({ erro: 'Este currículo ainda não foi lido pela IA — não há o que analisar.' });
    if (c.disc && !req.query.refazer) return res.json({ disc: c.disc, cache: true });
    try {
      const disc = await discSvc.analisar(c);
      disc.por = (req.session.usuario || {}).nome || '';
      candidatos.update({ _id: c._id }, { $set: { disc, atualizado_em: new Date() } }, {}, e2 => {
        if (e2) return res.status(500).json({ erro: 'Perfil estimado, mas falhou ao gravar.' });
        res.json({ disc });
      });
    } catch (e) {
      // Mesma distinção do resto do módulo: IA fora do ar não é culpa do currículo.
      const infra = ehFalhaDeInfra(e);
      res.status(infra ? 503 : 500).json({ erro: (infra ? 'IA indisponível: ' : '') + e.message });
    }
  });
});

// Apaga a estimativa. Serve para quando o RH aplicou o DISC de verdade (ou discordou da
// leitura) e não quer o palpite pendurado no perfil.
router.delete('/candidatos/:id/disc', requerRHouTI, (req, res) => {
  candidatos.update({ _id: req.params.id }, { $unset: { disc: true }, $set: { atualizado_em: new Date() } }, {}, err =>
    err ? res.status(500).json({ erro: 'Erro.' }) : res.json({ sucesso: true }));
});

router.post('/candidatos/:id/reprocessar', requerTI, (req, res) => {
  candidatos.findOne({ _id: req.params.id }, (err, c) => {
    if (err || !c) return res.status(404).json({ erro: 'Candidato não encontrado.' });
    if (!c.arquivo) return res.status(400).json({ erro: 'Candidato sem arquivo para reprocessar.' });
    extrairNaFila(path.join(__dirname, '../public/uploads', c.arquivo), c.mimetype)
      .then(dados => candidatos.update({ _id: c._id }, { $set: { dados, nome: dados.nome || 'Sem nome', processado: true, erro: null, aguardando_limite: false, aguardando_ia: false, atualizado_em: new Date() } }, {}, () => res.json({ sucesso: true })))
      .catch(async e => {
        // IA fora do ar: o currículo continua guardado (aguardando_ia) para uma nova
        // tentativa quando a IA voltar. Só a tela avisa; nada é apagado.
        if (ehFalhaDeInfra(e)) {
          await new Promise(r => candidatos.update({ _id: c._id }, { $set: { erro: null, nome: c.processado ? c.nome : 'Aguardando IA', aguardando_ia: !c.processado, motivo_espera: String(e.message || '').slice(0, 200), atualizado_em: new Date() } }, {}, r));
          return res.status(503).json({ erro: 'IA indisponível: ' + e.message + ' — o currículo foi mantido e pode ser reprocessado depois.' });
        }
        // Mesma regra do lote: currículo que nunca foi lido e falhou de novo é apagado.
        if (!c.processado && !e.limiteDiario) {
          await descartarCurriculo(c, e.message || 'Falha ao reprocessar.').catch(() => {});
          return res.status(500).json({ erro: e.message, excluido: true });
        }
        res.status(500).json({ erro: e.message });
      });
  });
});

// Abre o currículo original (PDF/imagem no navegador; Word baixa). Nome amigável no download.
router.get('/candidatos/:id/arquivo', requerRHouTI, (req, res) => {
  candidatos.findOne({ _id: req.params.id }, (err, c) => {
    if (err || !c || !c.arquivo) return res.status(404).json({ erro: 'Currículo não encontrado.' });
    const caminho = path.join(__dirname, '../public/uploads', path.basename(c.arquivo));
    if (!fs.existsSync(caminho)) return res.status(404).json({ erro: 'Arquivo não está mais no servidor.' });
    const nome = `curriculo-${(c.nome || 'candidato').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}${path.extname(c.arquivo)}`;
    if (c.mimetype) res.type(c.mimetype);
    res.setHeader('Content-Disposition', `inline; filename="${nome}"`);
    res.sendFile(caminho);
  });
});

router.post('/candidatos/:id/status', requerRHouTI, (req, res) => {
  const { status } = req.body;
  if (!config.STATUS_CANDIDATO.includes(status)) return res.status(400).json({ erro: 'Status inválido.' });
  candidatos.update({ _id: req.params.id }, { $set: { status, atualizado_em: new Date() } }, {}, err => err ? res.status(500).json({ erro: 'Erro.' }) : res.json({ sucesso: true }));
});

router.delete('/candidatos/:id', requerRHouTI, (req, res) => {
  candidatos.findOne({ _id: req.params.id }, (errFind, c) => {
    candidatos.remove({ _id: req.params.id }, {}, err => {
      if (err) return res.status(500).json({ erro: 'Erro.' });
      // Limpa as notas de triagem órfãs e o arquivo em disco.
      ranqueamentos.remove({ candidato_id: req.params.id }, { multi: true }, () => {});
      if (c && c.arquivo) { try { fs.unlinkSync(path.join(__dirname, '../public/uploads', c.arquivo)); } catch (_) {} }
      res.json({ sucesso: true });
    });
  });
});

function resumir(c) {
  const d = c.dados || {};
  // sexo_info vai também no resumo da lista (não só no perfil): o card precisa mostrar
  // o sexo, e a ORIGEM é o que permite marcar quando é estimado pelo nome.
  const si = sexoSvc.classificar(d, c.nome);
  return { _id: c._id, nome: c.nome, origem: c.origem, status: c.status, processado: c.processado, erro: c.erro, email: d.email || '', telefone: d.telefone || '', cargo_pretendido: d.cargo_pretendido || '', cidade: d.cidade || '', anos_experiencia: d.anos_experiencia || 0, idade: parseInt(d.idade, 10) || 0, escolaridade: d.escolaridade || '', setor: d.setor || '', sexo_info: si, disc: c.disc ? { perfil: c.disc.perfil, perfil_nome: c.disc.perfil_nome, titulo: c.disc.titulo, confianca: c.disc.confianca } : null, habilidades: d.habilidades || [], resumo: d.resumo || '', recebido_em: c.recebido_em };
}

router.get('/vagas', requerRHouTI, (req, res) => {
  vagas.find({}).sort({ criada_em: -1 }).exec((err, lista) => {
    if (err) return res.status(500).json({ erro: 'Erro.' });
    lista = lista || [];
    // A contagem de triados vive na coleção `ranqueamentos` (1 registro por vaga+candidato),
    // não no doc da vaga — por isso o card mostrava sempre 0. Anexa `avaliados` a cada vaga.
    ranqueamentos.find({}).exec((e2, rks) => {
      const porVaga = {};
      (rks || []).forEach(r => { porVaga[r.vaga_id] = (porVaga[r.vaga_id] || 0) + 1; });
      res.json(lista.map(v => ({ ...v, avaliados: porVaga[v._id] || 0 })));
    });
  });
});

router.post('/vagas', requerRHouTI, (req, res) => {
  const { titulo, setor, senioridade, local, descricao, habilidades } = req.body;
  if (!titulo || !descricao) return res.status(400).json({ erro: 'Título e descrição são obrigatórios.' });
  const doc = { _id: uuidv4(), titulo: titulo.trim(), setor: (setor||'').trim(), senioridade: (senioridade||'').trim(), local: (local||'').trim(), descricao: descricao.trim(), habilidades: Array.isArray(habilidades) ? habilidades : (habilidades||'').split(',').map(s=>s.trim()).filter(Boolean), status: 'Aberta', criada_em: new Date() };
  vagas.insert(doc, (err, nova) => err ? res.status(500).json({ erro: 'Erro ao criar vaga.' }) : res.json(nova));
});

router.post('/vagas/:id/status', requerRHouTI, (req, res) => {
  const { status } = req.body;
  if (!config.STATUS_VAGA.includes(status)) return res.status(400).json({ erro: 'Status inválido.' });
  vagas.update({ _id: req.params.id }, { $set: { status } }, {}, err => err ? res.status(500).json({ erro: 'Erro.' }) : res.json({ sucesso: true }));
});

router.delete('/vagas/:id', requerRHouTI, (req, res) => {
  vagas.remove({ _id: req.params.id }, {}, (err) => {
    if (err) return res.status(500).json({ erro: 'Erro.' });
    // Vaga excluída não deixa rastro: derruba todas as triagens/notas dela junto.
    ranqueamentos.remove({ vaga_id: req.params.id }, { multi: true }, () => {});
    res.json({ sucesso: true });
  });
});

// Progresso da triagem em andamento (uma por vez) — a tela acompanha via /triar/status.
let triagem = { ativo: false, vaga_id: null, total: 0, feitos: 0, avaliados: 0, erro: null, concluida: false };

router.post('/vagas/:id/triar', requerRHouTI, (req, res) => {
  if (triagem.ativo) return res.status(409).json({ erro: 'Já existe uma triagem em andamento — aguarde terminar.' });
  // Reserva SÍNCRONA (antes dos callbacks async) — dois cliques não iniciam duas triagens.
  triagem = { ativo: true, vaga_id: req.params.id, total: 0, feitos: 0, avaliados: 0, erro: null, concluida: false };
  vagas.findOne({ _id: req.params.id }, (err, v) => {
    if (err || !v) { triagem.ativo = false; return res.status(404).json({ erro: 'Vaga não encontrada.' }); }
    candidatos.find({ processado: true }, async (err2, lista) => {
      if (err2) { triagem.ativo = false; return res.status(500).json({ erro: 'Erro ao buscar candidatos.' }); }
      lista = lista || [];
      // Triagem por setor: considera apenas candidatos do mesmo setor da vaga
      // (quando a vaga tem setor definido), limitada aos 30 mais recentes.
      const norm = s => (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
      if (v.setor) {
        const alvo = norm(v.setor);
        lista = lista.filter(c => norm((c.dados || {}).setor) === alvo);
      }
      lista.sort((a, b) => new Date(b.recebido_em || 0) - new Date(a.recebido_em || 0));
      lista = lista.slice(0, 30);
      if (!lista.length) { triagem.ativo = false; return res.status(400).json({ erro: v.setor ? `Nenhum candidato processado no setor "${v.setor}" para triar.` : 'Nenhum candidato processado para triar.' }); }

      // Responde JÁ; a triagem roda em segundo plano e a tela acompanha o progresso.
      triagem.total = lista.length;
      res.json({ iniciada: true, total: lista.length });

      (async () => {
        try {
          const mapa = await ranquear(v, lista, (feitos) => { triagem.feitos = feitos; });
          const agora = new Date();
          await Promise.all(Object.entries(mapa).map(([cand_id, aval]) => new Promise(resolve => {
            ranqueamentos.update({ chave: `${v._id}:${cand_id}` }, { chave: `${v._id}:${cand_id}`, vaga_id: v._id, candidato_id: cand_id, ...aval, triado_em: agora }, { upsert: true }, () => resolve());
          })));
          triagem.avaliados = Object.keys(mapa).length;
          triagem.feitos = triagem.total;
          triagem.concluida = true;
        } catch (e) {
          triagem.erro = e.message || 'Falha na triagem.';
        } finally {
          triagem.ativo = false;
        }
      })();
    });
  });
});

// Progresso da triagem desta vaga (barra + spinner da tela).
router.get('/vagas/:id/triar/status', requerRHouTI, (req, res) => {
  if (triagem.vaga_id === req.params.id) {
    return res.json({ ativo: triagem.ativo, total: triagem.total, feitos: triagem.feitos, avaliados: triagem.avaliados, erro: triagem.erro, concluida: triagem.concluida });
  }
  res.json({ ativo: false, deOutraVaga: triagem.ativo });
});

// Saldo de IA do dia para a tela de Vagas & Triagem: pool de triagem + reserva (extração).
router.get('/ia/status', requerRHouTI, async (req, res) => {
  try {
    const triagem = await ia.disponibilidade('triagem');
    const reserva = await ia.disponibilidade('extracao');
    res.json({ triagem, reserva, pode_triar: triagem.disponiveis > 0 || reserva.disponiveis > 0 });
  } catch (e) {
    res.status(500).json({ erro: e.message || 'Falha ao checar a IA.' });
  }
});

router.get('/vagas/:id/ranking', requerRHouTI, (req, res) => {
  ranqueamentos.find({ vaga_id: req.params.id }).sort({ nota: -1 }).exec((err, notas) => {
    if (err) return res.status(500).json({ erro: 'Erro.' });
    if (!notas.length) return res.json([]);
    candidatos.find({}, (err2, todos) => {
      const porId = {}; (todos || []).forEach(c => { porId[c._id] = c; });
      // Notas de candidatos já excluídos: some da lista e limpa do banco.
      const orfas = notas.filter(n => !porId[n.candidato_id]).map(n => n._id);
      if (orfas.length) ranqueamentos.remove({ _id: { $in: orfas } }, { multi: true }, () => {});
      res.json(notas.filter(n => porId[n.candidato_id]).map(n => {
        const c = porId[n.candidato_id]; const d = c.dados || {};
        return { candidato_id: n.candidato_id, nome: c.nome || 'Sem nome', cidade: d.cidade || '', cargo_pretendido: d.cargo_pretendido || '', anos_experiencia: d.anos_experiencia || 0, nota: n.nota, resumo: n.resumo, pontos_fortes: n.pontos_fortes, lacunas: n.lacunas, recomendacao: n.recomendacao };
      }));
    });
  });
});

router.get('/config/dados', requerTI, async (req, res) => {
  const w = (typeof whatsModule.status === 'function') ? await whatsModule.status() : null;
  res.json({
    // Segredos não voltam ao navegador: a tela mostra só se há chave configurada (_status).
    GROQ_API_KEY: '',
    GROQ_BASE_URL: config.GROQ.BASE_URL,
    MODELO_IA: config.GROQ.MODELO,
    IA_CRITERIOS: config.IA_CRITERIOS,
    EMAIL_HOST: config.EMAIL.HOST,
    EMAIL_PORT: String(config.EMAIL.PORT_IMAP),
    EMAIL_USER: config.EMAIL.USER,
    EMAIL_INTERVALO_MS: String(config.EMAIL.INTERVALO_MS),
    EMAIL_FILTRO: config.EMAIL.FILTRO,
    WHATSAPP_GRUPO_NOME: config.WHATSAPP.GRUPO_NOME,
    WHATSAPP_AUTOINICIAR: String(config.WHATSAPP.AUTOINICIAR),
    IA_PROMPTS: { base: BASE_INSTRUCOES, ...iaConfig.ler(), setores_oficiais: config.SETORES_CURRICULO },
    _status: {
      groq_ok: ia.totalProviders() > 0,
      email_ativo: config.EMAIL.HABILITADO,
      email: require('../ingest/email').statusCanal(),
      whatsapp_ativo: !!(w && w.ativo),
      whatsapp: w
    }
  });
});

router.post('/config', requerTI, (req, res) => {
  const b = req.body || {};
  const antesEmail = `${config.EMAIL.HOST}|${config.EMAIL.USER}|${config.EMAIL.PASS}`;
  // .env é linha única: critérios com quebra de linha viram espaço.
  const criterios = b.IA_CRITERIOS !== undefined ? String(b.IA_CRITERIOS).replace(/\r?\n+/g, ' ').trim() : undefined;
  const novos = {
    GROQ_API_KEY: b.GROQ_API_KEY,
    GROQ_BASE_URL: b.GROQ_BASE_URL,
    MODELO_IA: b.MODELO_IA,
    IA_CRITERIOS: criterios,
    EMAIL_HOST: b.EMAIL_HOST,
    EMAIL_PORT: b.EMAIL_PORT,
    EMAIL_USER: b.EMAIL_USER,
    EMAIL_PASS: b.EMAIL_PASS,
    EMAIL_INTERVALO_MS: b.EMAIL_INTERVALO_MS,
    EMAIL_FILTRO: b.EMAIL_FILTRO,
    WHATSAPP_GRUPO_NOME: b.WHATSAPP_GRUPO_NOME,
    WHATSAPP_AUTOINICIAR: b.WHATSAPP_AUTOINICIAR
  };
  try { salvarEnv(novos); }
  catch (e) { return res.status(500).json({ erro: 'Falha ao gravar .env: ' + e.message }); }

  // Segredo em branco = "não mexer" (mesma regra do salvarEnv): o formulário nunca recebe a chave atual.
  if (b.GROQ_API_KEY !== undefined && String(b.GROQ_API_KEY).trim() !== '') config.GROQ.API_KEY = b.GROQ_API_KEY;
  if (b.GROQ_BASE_URL !== undefined) config.GROQ.BASE_URL = b.GROQ_BASE_URL;
  if (b.MODELO_IA !== undefined) config.GROQ.MODELO = b.MODELO_IA;
  if (criterios !== undefined) config.IA_CRITERIOS = criterios;
  if (b.WHATSAPP_AUTOINICIAR !== undefined) config.WHATSAPP.AUTOINICIAR = String(b.WHATSAPP_AUTOINICIAR) !== 'false';
  if (b.WHATSAPP_GRUPO_NOME && b.WHATSAPP_GRUPO_NOME.trim() !== config.WHATSAPP.GRUPO_NOME) {
    config.WHATSAPP.GRUPO_NOME = b.WHATSAPP_GRUPO_NOME.trim();
    // Vale na hora, sem restart: esquece o grupo antigo e procura o novo.
    if (typeof whatsModule.redefinirGrupo === 'function') whatsModule.redefinirGrupo().catch(() => {});
  }
  ia.resetClient();

  // E-mail também vale na hora: aplica no config em runtime e religa o loop IMAP.
  const depoisEmail = `${b.EMAIL_HOST||''}|${b.EMAIL_USER||''}|${b.EMAIL_PASS||''}`;
  if (depoisEmail !== antesEmail || b.EMAIL_PORT !== undefined || b.EMAIL_INTERVALO_MS !== undefined) {
    if (b.EMAIL_HOST !== undefined) config.EMAIL.HOST = b.EMAIL_HOST.trim();
    if (b.EMAIL_PORT !== undefined) config.EMAIL.PORT_IMAP = parseInt(b.EMAIL_PORT, 10) || 993;
    if (b.EMAIL_USER !== undefined) config.EMAIL.USER = b.EMAIL_USER.trim();
    if (b.EMAIL_PASS !== undefined && String(b.EMAIL_PASS) !== '') config.EMAIL.PASS = b.EMAIL_PASS;
    if (b.EMAIL_INTERVALO_MS !== undefined) config.EMAIL.INTERVALO_MS = parseInt(b.EMAIL_INTERVALO_MS, 10) || 120000;
    if (b.EMAIL_FILTRO !== undefined) config.EMAIL.FILTRO = String(b.EMAIL_FILTRO);
    config.EMAIL.HABILITADO = !!(config.EMAIL.HOST && config.EMAIL.USER && config.EMAIL.PASS);
    require('../ingest/email').reiniciarCanal(processarCurriculo);
  }
  res.json({ sucesso: true, reiniciar: [] });
});

// Prompts da IA: critérios gerais + por setor (data/ia-config.json). Vale na próxima triagem.
router.post('/config/ia', requerTI, (req, res) => {
  try {
    const doc = iaConfig.salvar(req.body || {});
    res.json({ sucesso: true, ...doc });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao gravar os prompts: ' + e.message });
  }
});

// Sinônimos da busca global (data/sinonimos.json). Texto <-> JSON na tela do TI.
router.get('/config/sinonimos', requerTI, (req, res) => {
  try {
    const json = busca.lerSinonimosJSON();
    res.json({ sucesso: true, texto: busca.sinonimosParaTexto(json) });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao ler sinônimos: ' + e.message });
  }
});

router.post('/config/sinonimos', requerTI, (req, res) => {
  try {
    const txt = (req.body && req.body.texto !== undefined) ? req.body.texto : (req.body || {});
    busca.gravarSinonimosTexto(txt && txt.texto !== undefined ? txt.texto : txt);
    res.json({ sucesso: true, texto: busca.sinonimosParaTexto(busca.lerSinonimosJSON()) });
  } catch (e) {
    res.status(500).json({ erro: 'Falha ao gravar sinônimos: ' + e.message });
  }
});

router.post('/config/testar-groq', requerTI, async (req, res) => {
  try {
    const r = await ia.testar();
    if (!r.length) return res.status(400).json({ ok: false, erro: 'Nenhuma chave Groq configurada no .env (GROQ_API_KEY, GROQ_API_KEY_2, GROQ_KEYS_EXTRACAO ou GROQ_KEYS_TRIAGEM).' });
    const oks = r.filter(x => x.ok);
    const resumo = r.map(x => `${x.nome}(${x.model}): ${x.ok ? 'OK' : 'falha — ' + x.detalhe}`).join(' | ');
    if (!oks.length) return res.status(400).json({ ok: false, erro: 'Nenhuma respondeu. ' + resumo });
    res.json({ ok: true, mensagem: `${oks.length}/${r.length} providers OK. ${resumo}` });
  } catch (e) {
    res.status(400).json({ ok: false, erro: e.message });
  }
});

router.post('/config/whatsapp/conectar', requerTI, async (req, res) => {
  try {
    if (!whatsModule || typeof whatsModule.iniciar !== 'function') return res.status(500).json({ ok: false, erro: 'Módulo WhatsApp indisponível.' });
    whatsModule.iniciar(processarCurriculo);
    res.json({ ok: true, mensagem: 'Conexão WhatsApp iniciada. Escaneie o QR Code.' });
  } catch (e) {
    res.status(500).json({ ok: false, erro: e.message });
  }
});

// Varredura sob demanda do e-mail: revisa TODOS os e-mails do período procurando currículos.
router.post('/config/email/varredura', requerTI, (req, res) => {
  try {
    const dias = Math.min(365, Math.max(1, parseInt((req.body || {}).dias, 10) || 30));
    require('../ingest/email').varrer(processarCurriculo, dias);
    res.json({ sucesso: true, dias });
  } catch (e) {
    res.status(409).json({ erro: e.message });
  }
});

// Varredura do histórico do grupo do WhatsApp (melhor esforço).
router.post('/config/whatsapp/varredura', requerTI, async (req, res) => {
  try {
    const mensagem = await whatsModule.varrerHistorico();
    res.json({ ok: true, mensagem });
  } catch (e) {
    res.status(400).json({ ok: false, erro: e.message });
  }
});

// Desvincular = logout + apagar a sessão salva (troca de número). Ação destrutiva, só TI.
router.post('/config/whatsapp/desvincular', requerTI, async (req, res) => {
  try {
    if (typeof whatsModule.desvincular === 'function') await whatsModule.desvincular();
    res.json({ ok: true, mensagem: 'Número desvinculado e sessão apagada. Clique em "Conectar / Gerar QR" para parear outro número.' });
  } catch (e) {
    res.status(500).json({ ok: false, erro: e.message });
  }
});

router.post('/config/whatsapp/desconectar', requerTI, async (req, res) => {
  try {
    if (typeof whatsModule.desconectar === 'function') await whatsModule.desconectar();
    res.json({ ok: true, mensagem: 'WhatsApp desconectado.' });
  } catch (e) {
    res.status(500).json({ ok: false, erro: e.message });
  }
});

router.get('/config/whatsapp/qr', requerTI, async (req, res) => {
  try {
    const png = typeof whatsModule.getQrPng === 'function' ? await whatsModule.getQrPng() : null;
    if (!png) return res.json({ hasQr: false });
    res.json({ hasQr: true, pngBase64: png });
  } catch (e) {
    res.status(500).json({ hasQr: false, erro: e.message });
  }
});

module.exports = router;
