const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, downloadMediaMessage } = require('@whiskeysockets/baileys');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { extPorMime } = require('../services/mime');

const AUTH_DIR = path.join(__dirname, '..', 'data', 'whatsapp-session');
// Lido a CADA uso (não congelado no boot): a tela do TI troca o grupo em runtime.
function grupoAlvo() { return (config.WHATSAPP && config.WHATSAPP.GRUPO_NOME) || 'Currículos'; }

let socket = null;
let groupJid = null;
let desconexaoManual = false; // desconectado pela tela do TI: NÃO religar sozinho
let procCb = null;            // referência do processarCurriculo (usada pela varredura de histórico)
let ultimaChave = null;       // key+timestamp da última msg vista no grupo (âncora do histórico)
const varreduraWpp = { ativo: false, examinadas: 0, coletados: 0, solicitada_em: null };
let qrCallback = null;
let statusCallback = null;
let currentQr = null;
let currentPngBase64 = null;

// ===== Diagnóstico (exibido na tela do TI) =====
let conectadoEm = null;        // quando a conexão abriu
let iniciadoEm = null;         // quando o iniciar() foi chamado (processo/boot)
let ultimaVerificacao = null;  // último groupFetch (procura de grupo)
let ultimaMsgGrupo = null;     // última mensagem vista no grupo monitorado
let ultimaMsgTipo = null;      // tipo(s) de conteúdo da última msg do grupo
let ultimoCurriculo = null;    // { em, contato } do último CV baixado
let totalCurriculos = 0;       // CVs recebidos nesta execução
let ultimoErro = null;         // { em, msg }
let gruposVisiveis = [];       // nomes dos grupos que o bot enxerga
let motivoAtual = 'nao_iniciado';

function setStatus(status) {
  if (typeof statusCallback === 'function') statusCallback(status);
}
function registrarErro(msg) {
  ultimoErro = { em: new Date(), msg };
}

// Normaliza para comparar sem depender de acento/maiúsculas/espaços.
function normalizar(s) {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

// WhatsApp aninha mídia dentro de wrappers (efêmera, ver-uma-vez, doc com legenda).
// Desembrulha até chegar no conteúdo real com documentMessage/imageMessage.
function desembrulhar(conteudo) {
  let m = conteudo || {};
  m = (m.ephemeralMessage && m.ephemeralMessage.message) || m;
  m = (m.viewOnceMessage && m.viewOnceMessage.message)
    || (m.viewOnceMessageV2 && m.viewOnceMessageV2.message) || m;
  m = (m.documentWithCaptionMessage && m.documentWithCaptionMessage.message) || m;
  return m;
}

async function iniciar(processarCurriculo, qrCb, statusCb) {
  if (typeof qrCb === 'function') qrCallback = qrCb;
  if (typeof statusCb === 'function') statusCallback = statusCb;
  iniciadoEm = new Date();
  desconexaoManual = false; // Conectar pela tela reabilita a reconexão automática
  tentativasReconexao = 0;  // clique manual = recomeça o backoff do zero
  proximaTentativaEm = null;

  try {
    await conectar(processarCurriculo);
  } catch (e) {
    console.error('[whatsapp] erro ao iniciar:', e.message);
    registrarErro('iniciar: ' + e.message);
    motivoAtual = 'erro';
    setStatus({ ativo: false, motivo: 'erro:' + e.message });
  }
}

async function conectar(processarCurriculo) {
  procCb = processarCurriculo;
  if (socket) {
    try { await socket.end(); } catch {}
    socket = null;
  }
  motivoAtual = 'conectando';
  setStatus({ ativo: false, motivo: 'conectando' });
  // Reconexão parte limpa: re-localiza o grupo sem backoff nem cache da conexão anterior.
  groupJid = null;
  gruposDescartados.clear();
  ultimaTentativaLocalizar = 0;
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  // printQRInTerminal foi descontinuado no Baileys v7 — geramos o PNG nós mesmos.
  socket = makeWASocket({ auth: state, browser: ['Central RH', 'Chrome', '1.0'], syncFullHistory: false });
  socket.ev.on('creds.update', saveCreds);
  socket.ev.on('connection.update', async ({ connection, lastDisconnect, qr: qrCode }) => {
    if (qrCode) {
      currentQr = qrCode;
      try {
        const QRCode = require('qrcode');
        currentPngBase64 = (await QRCode.toDataURL(qrCode)).replace('data:image/png;base64,', '');
      } catch (e) {
        currentPngBase64 = null;
      }
      motivoAtual = 'aguardando_qr';
      console.log('[whatsapp] QR Code gerado. Escaneie com o WhatsApp.');
      if (typeof qrCallback === 'function') qrCallback(qrCode);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.code;
      console.log('[whatsapp] conexão encerrada:', code, DisconnectReason[code] || code);
      conectadoEm = null;
      if (desconexaoManual) {
        // Desconectado pela tela do TI: fica desconectado até clicar em Conectar.
        motivoAtual = 'desconectado';
        setStatus({ ativo: false, motivo: 'desconectado' });
        return;
      }
      // 408/timedOut numa sessão SEM credencial não é "a conexão caiu": é o QR que ficou
      // na tela e expirou sem ninguém escanear. Reportar 'fechado:timedOut' mandava o TI
      // caçar um problema de rede que não existia — o que faltava era escanear.
      const semCredencial = !(socket && socket.authState && socket.authState.creds && socket.authState.creds.me);
      motivoAtual = (semCredencial && code === DisconnectReason.timedOut)
        ? 'qr_expirado'
        : 'fechado:' + (DisconnectReason[code] || code);
      setStatus({ ativo: false, motivo: motivoAtual });
      if (code !== DisconnectReason.loggedOut) {
        // ANTES: setTimeout(conectar, 5000) fixo e infinito. Quando o WhatsApp recusa o
        // handshake (ex.: 405), isso vira uma martelada de ~12 tentativas por minuto que
        // o próprio WhatsApp passa a barrar por excesso — a "correção" alimentava a falha.
        // Agora: backoff exponencial 5s→10s→20s… até 5 min, zerado a cada conexão OK.
        tentativasReconexao++;
        const espera = Math.min(5000 * Math.pow(2, tentativasReconexao - 1), 300000);
        console.log(`[whatsapp] reconectando em ${Math.round(espera / 1000)}s (tentativa ${tentativasReconexao}).`);
        proximaTentativaEm = new Date(Date.now() + espera);
        setTimeout(() => conectar(processarCurriculo), espera);
      } else {
        // Sessão encerrada do lado do WhatsApp (aparelho removido em "Aparelhos
        // conectados" ou expirada). O creds.json no disco virou lixo: enquanto ele
        // existir, o Baileys tenta RETOMAR a sessão e nunca emite QR — pedir "escaneie
        // de novo" sem apagar as credenciais deixava a tela em um beco sem saída, onde
        // todo Conectar repetia loggedOut. Então apagamos e reconectamos: sem credencial,
        // o próximo handshake gera QR sozinho.
        console.log('[whatsapp] sessão encerrada pelo WhatsApp — apagando credenciais para gerar QR novo.');
        currentQr = null;
        currentPngBase64 = null;
        groupJid = null;
        if (limpandoSessao) return; // já estamos no meio de uma limpeza: não empilha
        limpandoSessao = true;
        motivoAtual = 'logado_fora';
        setStatus({ ativo: false, motivo: 'logado_fora' });
        apagarCredenciais(socket);
        socket = null;
        setTimeout(() => {
          limpandoSessao = false;
          // Sem credencial no disco, este conectar() cai no fluxo de pareamento (QR).
          conectar(procCb).catch(e => registrarErro('reconectar após logout: ' + e.message));
        }, 1500);
      }
    }
    if (connection === 'open') {
      console.log('[whatsapp] conectado com sucesso.');
      tentativasReconexao = 0;
      proximaTentativaEm = null;
      currentQr = null;
      currentPngBase64 = null;
      conectadoEm = new Date();
      motivoAtual = 'conectado';
      setStatus({ ativo: true, motivo: null });
      // Primeiro a memória (leve); só cai na listagem completa se não houver memo.
      if (!(await retomarGrupo())) await localizarGrupo();
    }
  });
  // Histórico chega por este evento quando a varredura pede (fetchMessageHistory).
  socket.ev.on('messaging-history.set', async ({ messages }) => {
    if (!varreduraWpp.ativo || !groupJid) return;
    for (const m of messages || []) {
      try {
        const jid = m.key && m.key.remoteJid;
        if (jid !== groupJid || !m.message) continue;
        varreduraWpp.examinadas++;
        const conteudo = desembrulhar(m.message);
        const midia = conteudo.documentMessage || conteudo.imageMessage;
        if (!midia) continue;
        const mimetype = midia.mimetype || 'application/pdf';
        if (!config.MIMES_ACEITOS.test(mimetype)) continue;
        await salvarEAnexo({ key: m.key, message: conteudo }, mimetype, m.key.participant || jid, procCb, midia.fileName || midia.title || '');
        varreduraWpp.coletados++;
      } catch (e) {
        registrarErro('varredura: ' + e.message); // mídia antiga pode ter expirado no servidor
      }
    }
    console.log(`[whatsapp/varredura] histórico: ${varreduraWpp.examinadas} msg(s) do grupo examinadas, ${varreduraWpp.coletados} currículo(s).`);
  });

  socket.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      const jid = m.key && m.key.remoteJid;
      if (!m.message || !jid || !jid.endsWith('@g.us')) continue; // só grupos
      // Se ainda não achamos o grupo, identifica SÓ este jid (groupMetadata é leve —
      // escapa do rate-overlimit que o groupFetchAllParticipating toma).
      if (!groupJid) await identificarGrupoPorJid(jid);
      if (jid !== groupJid) continue;

      // Âncora do histórico: a varredura sob demanda precisa de uma mensagem de referência.
      ultimaChave = { key: m.key, ts: m.messageTimestamp };

      // Vê QUALQUER mensagem do grupo — inclusive as enviadas pelo próprio número (fromMe).
      const conteudo = desembrulhar(m.message);
      const tipos = Object.keys(conteudo || {});
      ultimaMsgGrupo = new Date();
      ultimaMsgTipo = tipos.join(', ') || '(vazio)';
      console.log(`[whatsapp] msg no grupo — type=${type} fromMe=${!!m.key.fromMe} conteudo=[${ultimaMsgTipo}]`);

      const midia = conteudo.documentMessage || conteudo.imageMessage;
      if (!midia) {
        console.log('[whatsapp] mensagem sem PDF/imagem (provável texto) — nada a extrair.');
        continue;
      }
      const mimetype = midia.mimetype || 'application/pdf';
      if (!config.MIMES_ACEITOS.test(mimetype)) {
        console.log(`[whatsapp] anexo ignorado (tipo ${mimetype}). Aceitos: PDF, JPG, PNG, WEBP.`);
        continue;
      }
      const contato = m.key.participant || jid;
      const nomeOriginal = midia.fileName || midia.title || '';
      await salvarEAnexo({ key: m.key, message: conteudo }, mimetype, contato, processarCurriculo, nomeOriginal);
    }
  });
}

let ultimaTentativaLocalizar = 0;
let retryLocalizarAgendado = false;
const gruposDescartados = new Set(); // jids já inspecionados que NÃO são o grupo alvo

// ===== Memória do grupo (sobrevive a reconexões e a restarts) =====
// O Baileys derruba/religa a conexão com frequência; sem memória, cada religada
// zerava o grupo e caía de novo no rate-overlimit da listagem completa.
const MEMO_PATH = path.join(__dirname, '..', 'data', 'grupo-memo.json');
let grupoMemo = null;
try { grupoMemo = JSON.parse(fs.readFileSync(MEMO_PATH, 'utf8')); } catch (_) { /* sem memo ainda */ }

function lembrarGrupo(jid, nome) {
  grupoMemo = { jid, nome };
  try { fs.writeFileSync(MEMO_PATH, JSON.stringify(grupoMemo)); } catch (_) {}
}
function esquecerGrupo() {
  grupoMemo = null;
  try { fs.rmSync(MEMO_PATH, { force: true }); } catch (_) {}
}

// Reconexão/boot: retoma o grupo lembrado com UMA chamada leve (groupMetadata),
// sem passar pela listagem completa que toma rate limit.
// Logo depois do 'open' o WhatsApp ainda está sincronizando: o IQ de metadata volta sem o
// nó <group> e o Baileys estoura "Invalid group metadata response: missing <group> node".
// Isso NÃO quer dizer que o grupo sumiu — é pergunta cedo demais. Com uma tentativa só,
// esse soluço virava canal morto até alguém mandar mensagem no grupo. Agora insiste.
const ESPERAS_RETOMAR = [0, 2000, 5000, 10000];
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function retomarGrupo() {
  if (!socket || groupJid) return !!groupJid;
  if (!grupoMemo || normalizar(grupoMemo.nome) !== normalizar(grupoAlvo())) return false;
  const jidMemo = grupoMemo.jid;
  const socketDaVez = socket; // se reconectar durante a espera, esta rodada não vale mais
  for (const espera of ESPERAS_RETOMAR) {
    if (espera) await dormir(espera);
    if (socket !== socketDaVez || groupJid) return !!groupJid;
    try {
      const meta = await socket.groupMetadata(jidMemo);
      if (meta && normalizar(meta.subject) === normalizar(grupoAlvo())) {
        groupJid = jidMemo;
        motivoAtual = 'monitorando';
        if (!gruposVisiveis.includes(meta.subject)) gruposVisiveis.push(meta.subject);
        console.log(`[whatsapp] grupo retomado da memória: ${meta.subject}`);
        setStatus({ ativo: true, grupo: meta.subject, jid: groupJid, motivo: null });
        return true;
      }
      esquecerGrupo(); // o servidor RESPONDEU e é outro grupo: o memo está velho
      return false;
    } catch (e) {
      registrarErro('retomarGrupo: ' + e.message);
      console.log(`[whatsapp] retomarGrupo falhou (${e.message}) — tentando de novo.`);
    }
  }
  // Esgotou as tentativas: o memo FICA (o grupo provavelmente existe; quem não respondeu
  // foi o servidor). localizarGrupo() assume daqui com a listagem completa.
  console.log('[whatsapp] não deu para retomar o grupo pela memória — caindo na listagem completa.');
  return false;
}

async function localizarGrupo() {
  if (!socket || groupJid) return;
  // Backoff: groupFetchAllParticipating é pesada e toma rate-overlimit — no máximo 1/min.
  const agora = Date.now();
  if (agora - ultimaTentativaLocalizar < 60000) return;
  ultimaTentativaLocalizar = agora;
  try {
    ultimaVerificacao = new Date();
    const chats = await socket.groupFetchAllParticipating();
    const grupos = Object.values(chats);
    gruposVisiveis = grupos.map(g => g.subject).filter(Boolean);
    const alvo = grupos.find(g => normalizar(g.subject) === normalizar(grupoAlvo()));
    if (!alvo) {
      console.log(`[whatsapp] grupo "${grupoAlvo()}" não encontrado ou bot não está nele.`);
      console.log(`[whatsapp] grupos visíveis (${gruposVisiveis.length}): ${gruposVisiveis.join(' | ') || '(nenhum)'}`);
      groupJid = null;
      motivoAtual = 'grupo_nao_encontrado';
      setStatus({ ativo: !!socket, grupo: null, motivo: 'grupo_nao_encontrado' });
      agendarRetryLocalizar(); // sem isto era beco sem saída: só uma msg no grupo destravava
      return;
    }
    groupJid = alvo.id;
    motivoAtual = 'monitorando';
    lembrarGrupo(alvo.id, alvo.subject);
    console.log(`[whatsapp] monitorando grupo: ${alvo.subject} (${groupJid})`);
    setStatus({ ativo: true, grupo: alvo.subject, jid: groupJid, motivo: null });
  } catch (e) {
    console.error('[whatsapp] falha ao localizar grupo:', e.message);
    registrarErro('localizarGrupo: ' + e.message);
    setStatus({ ativo: !!socket, grupo: null, motivo: 'erro:' + e.message });
    agendarRetryLocalizar(); // rate limit e afins: re-tenta em 90s
  }
}

// Re-agenda a procura do grupo em 90s, sem empilhar timers. Vale tanto para a falha (rate
// limit) quanto para "não encontrado" — o bot pode ter sido adicionado ao grupo depois do
// boot, e até aqui ninguém percebia isso enquanto não caísse uma mensagem no grupo.
function agendarRetryLocalizar() {
  if (retryLocalizarAgendado) return;
  retryLocalizarAgendado = true;
  setTimeout(() => {
    retryLocalizarAgendado = false;
    ultimaTentativaLocalizar = 0;
    if (socket && conectadoEm && !groupJid) localizarGrupo();
  }, 90000);
}

// Caminho leve: identifica o grupo pela PRÓPRIA mensagem que chegou, consultando só aquele jid.
async function identificarGrupoPorJid(jid) {
  if (!socket || groupJid || gruposDescartados.has(jid)) return;
  try {
    const meta = await socket.groupMetadata(jid);
    if (meta && normalizar(meta.subject) === normalizar(grupoAlvo())) {
      groupJid = jid;
      motivoAtual = 'monitorando';
      lembrarGrupo(jid, meta.subject);
      if (!gruposVisiveis.includes(meta.subject)) gruposVisiveis.push(meta.subject);
      console.log(`[whatsapp] grupo identificado pela mensagem: ${meta.subject} (${jid})`);
      setStatus({ ativo: true, grupo: meta.subject, jid, motivo: null });
    } else {
      gruposDescartados.add(jid); // não é o alvo — não consulta de novo
    }
  } catch (e) {
    registrarErro('groupMetadata: ' + e.message);
  }
}

async function salvarEAnexo(mensagem, mimetype, contato, processarCurriculo, nomeOriginal) {
  try {
    const buffer = await downloadMediaMessage(
      mensagem, 'buffer', {},
      { reuploadRequest: socket.updateMediaMessage }
    );
    const ext = extPorMime(mimetype, nomeOriginal) || '.bin';
    const nome = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}${ext}`;
    const destino = path.join(__dirname, '..', 'public', 'uploads');
    fs.mkdirSync(destino, { recursive: true });
    fs.writeFileSync(path.join(destino, nome), buffer);
    await processarCurriculo({ arquivo: nome, mimetype, origem: 'whatsapp', contato });
    totalCurriculos++;
    ultimoCurriculo = { em: new Date(), contato };
    console.log(`[whatsapp] currículo recebido de ${contato} (total nesta execução: ${totalCurriculos})`);
  } catch (e) {
    console.error('[whatsapp] erro ao salvar anexo:', e.message);
    registrarErro('download: ' + e.message);
  }
}

async function status() {
  const autenticado = !!(socket && socket.authState && socket.authState.creds && socket.authState.creds.me);
  return {
    ativo: !!socket && !!conectadoEm,
    autenticado,
    motivo: motivoAtual,
    grupo_nome_config: grupoAlvo(),
    grupo_monitorado: !!groupJid,
    grupo: groupJid ? { jid: groupJid, nome: grupoAlvo() } : null,
    grupos_visiveis: gruposVisiveis,
    iniciado_em: iniciadoEm,
    conectado_em: conectadoEm,
    ultima_verificacao: ultimaVerificacao,
    ultima_msg_grupo: ultimaMsgGrupo,
    ultima_msg_tipo: ultimaMsgTipo,
    ultimo_curriculo: ultimoCurriculo,
    total_curriculos: totalCurriculos,
    varredura: { ...varreduraWpp },
    tentativas_reconexao: tentativasReconexao,
    proxima_tentativa_em: proximaTentativaEm,
    ultimo_erro: ultimoErro
  };
}

// Apaga a sessão salva em disco. CRÍTICO: os listeners do socket saem ANTES do rmSync —
// senão um 'creds.update' atrasado regrava a pasta inteira e a limpeza não vale de nada.
// Usado pelo desvincular() (troca de número) e pela recuperação automática de loggedOut.
let limpandoSessao = false;
// Backoff da reconexão: zera quando conecta de verdade (connection === 'open') e quando o
// TI clica em Conectar. Sem isso, uma recusa persistente do WhatsApp vira martelada.
let tentativasReconexao = 0;
let proximaTentativaEm = null;
function apagarCredenciais(s) {
  try {
    if (s && s.ev) ['creds.update', 'connection.update', 'messages.upsert'].forEach(ev => {
      try { s.ev.removeAllListeners(ev); } catch (_) {}
    });
  } catch (_) {}
  try { if (s && s.ws) s.ws.close(); } catch (_) {}
  try { if (s) s.end(new Error('sessão descartada')); } catch (_) {}
  try {
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    fs.mkdirSync(AUTH_DIR, { recursive: true });
  } catch (e) {
    registrarErro('apagarCredenciais: ' + e.message);
  }
}

async function desconectar() {
  desconexaoManual = true; // antes do end(): o evento 'close' não pode religar
  try { if (socket) await socket.end(); } catch {}
  socket = null;
  groupJid = null;
  currentQr = null;
  currentPngBase64 = null;
  conectadoEm = null;
  motivoAtual = 'desconectado';
  setStatus({ ativo: false, motivo: 'desconectado' });
}

// Desvincula o número: sai da sessão no WhatsApp, APAGA as credenciais salvas e
// deixa tudo pronto para parear outro número (próximo Conectar gera QR novo).
async function desvincular() {
  desconexaoManual = true;
  const s = socket;
  socket = null; // ninguém mais usa este socket a partir daqui
  try { if (s) await s.logout(); } catch (e) { registrarErro('logout: ' + e.message); }
  apagarCredenciais(s); // desliga listeners, fecha o socket e apaga a pasta da sessão
  groupJid = null;
  esquecerGrupo(); // número novo pode nem estar no grupo — re-localiza do zero
  currentQr = null;
  currentPngBase64 = null;
  conectadoEm = null;
  gruposDescartados.clear();
  ultimaTentativaLocalizar = 0;
  motivoAtual = 'desvinculado';
  setStatus({ ativo: false, motivo: 'desvinculado' });
  console.log('[whatsapp] número desvinculado — sessão apagada; o próximo Conectar gera QR novo.');
}

// Varredura sob demanda do histórico do grupo (melhor esforço — o WhatsApp decide quanto entrega).
async function varrerHistorico() {
  if (!socket || !conectadoEm) throw new Error('WhatsApp não está conectado.');
  if (!groupJid) throw new Error('Grupo ainda não identificado — mande uma mensagem qualquer no grupo e tente de novo.');
  if (!ultimaChave) throw new Error('Preciso de uma mensagem de referência: mande qualquer mensagem no grupo e tente de novo.');
  varreduraWpp.ativo = true; varreduraWpp.examinadas = 0; varreduraWpp.coletados = 0; varreduraWpp.solicitada_em = new Date();
  setTimeout(() => { varreduraWpp.ativo = false; }, 120000); // janela de recepção
  await socket.fetchMessageHistory(100, ultimaChave.key, ultimaChave.ts);
  return 'Histórico solicitado (até 100 mensagens do grupo). O que chegar com currículo entra nos Perfis em instantes — acompanhe o status.';
}

// TI trocou o nome do grupo na tela: esquece o grupo atual e re-localiza com o nome novo.
async function redefinirGrupo() {
  groupJid = null;
  esquecerGrupo();
  gruposDescartados.clear();
  ultimaTentativaLocalizar = 0;
  if (socket && conectadoEm) await localizarGrupo();
}

async function getQrPng() {
  return currentPngBase64;
}

async function getQrString() {
  return currentQr;
}

module.exports = { iniciar, status, desconectar, desvincular, redefinirGrupo, varrerHistorico, getQrPng, getQrString };
