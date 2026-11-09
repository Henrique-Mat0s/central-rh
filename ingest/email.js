// Canal de ingestão por E-MAIL (IMAP) — PLUGÁVEL. Só roda se EMAIL_* estiver no .env.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { extPorMime } = require('../services/mime');

let ImapFlow, simpleParser;
try {
  ({ ImapFlow } = require('imapflow'));
  ({ simpleParser } = require('mailparser'));
} catch (_) { /* deps ausentes — canal não liga */ }

const PASTA_UPLOADS = path.join(__dirname, '..', 'public', 'uploads');
const TIMEOUT_MS = 30_000;

// Normaliza para comparar sem acento/caixa.
function norm(s) { return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }

// O e-mail interessa ao bot? Vazio = qualquer um; senão, o assunto OU o corpo precisam
// conter alguma das palavras-chave como PALAVRA INTEIRA ("cv" não casa dentro de "convite").
function interessa(parsed) {
  const filtro = (config.EMAIL.FILTRO || '').split(',').map(p => norm(p.trim())).filter(Boolean);
  if (!filtro.length) return true;
  const alvo = norm(`${parsed.subject || ''} ${parsed.text || ''}`);
  return filtro.some(p => new RegExp(`(^|[^a-z0-9])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(alvo));
}

// Assinaturas de e-mail vêm como imagens "inline" (com cid) — não são currículo.
function anexoAceito(att) {
  const ext = extPorMime(att.contentType, att.filename);
  if (!config.MIMES_ACEITOS.test(att.contentType) && !ext) return false;
  const ehImagem = /^image\//.test(att.contentType || '');
  const inline = att.contentDisposition === 'inline' || !!att.cid;
  if (ehImagem && inline) return false;
  return true;
}

// Retorna quantos currículos coletou neste ciclo (alimenta a saúde do canal).
// DUAS FASES: o imapflow trava se rodarmos comandos (flags, IA...) DENTRO do loop de
// fetch — era isso que fazia o ciclo morrer no 1º e-mail e nunca chegar nos demais.
async function verificarCaixa(processarCurriculo) {
  let coletados = 0;
  const client = new ImapFlow({
    host: config.EMAIL.HOST, port: config.EMAIL.PORT_IMAP, secure: true,
    auth: { user: config.EMAIL.USER, pass: config.EMAIL.PASS }, logger: false,
    connectTimeout: TIMEOUT_MS, idleTimeout: TIMEOUT_MS
  });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    // FASE 1: só baixa as fontes — nenhum outro comando no meio do fetch.
    const mensagens = [];
    for await (const msg of client.fetch({ seen: false }, { source: true })) {
      mensagens.push({ uid: msg.uid, source: msg.source });
    }
    // FASE 2: decide, salva anexos em disco, marca como lida e SÓ ENTÃO dispara a IA
    // (sem await — a extração demora e não pode prender a conexão IMAP).
    for (const m of mensagens) {
      const parsed = await simpleParser(m.source);
      // Caixa compartilhada com humanos: o que não é candidatura fica INTACTO (não lido).
      if (!interessa(parsed)) continue;
      const remetente = parsed.from && parsed.from.text ? parsed.from.text : '';
      let n = 0;
      for (const att of parsed.attachments || []) {
        if (!anexoAceito(att) || !att.content) continue;
        const ext = extPorMime(att.contentType, att.filename);
        const nome = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}${ext || '.bin'}`;
        fs.writeFileSync(path.join(PASTA_UPLOADS, nome), att.content);
        processarCurriculo({ arquivo: nome, mimetype: att.contentType, origem: 'email', contato: remetente }).catch(() => {});
        n++;
      }
      if (n) {
        coletados += n;
        await client.messageFlagsAdd(m.uid, ['\\Seen'], { uid: true }); // barra escapada: '\Seen' virava "Seen" e o servidor ignorava
        console.log(`[email] ${n} currículo(s) de ${remetente}`);
      }
    }
  } finally {
    lock.release();
    await client.logout();
  }
  return coletados;
}

// Geração do loop: religar o canal (tela do TI) invalida o loop antigo sem restart.
let geracao = 0;

// Saúde do canal — exibida na tela do TI (o loop antigo morria em silêncio e o badge mentia "ligado").
const saude = { rodando: false, ultima_verificacao: null, ultimo_sucesso: null, ultimo_erro: null, coletados: 0, em_espera_longa: false };

function iniciar(processarCurriculo) {
  const g = ++geracao; // qualquer loop anterior morre no próximo tique
  saude.rodando = false;
  if (!config.EMAIL.HABILITADO) { console.log('[email] canal desativado (configure EMAIL_* para ligar).'); return; }
  if (!ImapFlow) { console.log('[email] dependência imapflow/mailparser ausente — rode npm install.'); return; }

  // Falhas consecutivas ativam uma ESPERA LONGA (10 min) — o canal nunca morre de vez.
  const FALHAS_MAX = 5;
  const ESPERA_LONGA_MS = 10 * 60 * 1000;
  let falhasSeguidas = 0;

  async function rodar() {
    if (g !== geracao) return; // o canal foi religado com config nova — este loop aposenta
    saude.rodando = true;
    saude.ultima_verificacao = new Date();
    try {
      saude.coletados += await verificarCaixa(processarCurriculo);
      falhasSeguidas = 0;
      saude.ultimo_sucesso = new Date();
      saude.ultimo_erro = null;
      saude.em_espera_longa = false;
    } catch (e) {
      falhasSeguidas++;
      saude.ultimo_erro = { em: new Date(), msg: e.message };
      console.error(`[email] erro (${falhasSeguidas}/${FALHAS_MAX} falhas seguidas):`, e.message);
    }
    let espera = Math.max(1000, config.EMAIL.INTERVALO_MS || 60000);
    if (falhasSeguidas >= FALHAS_MAX) {
      espera = ESPERA_LONGA_MS;
      saude.em_espera_longa = true;
      console.log(`[email] ${falhasSeguidas} falhas seguidas — próxima tentativa em ${ESPERA_LONGA_MS / 60000} min (o canal NÃO desiste).`);
    }
    setTimeout(rodar, espera);
  }

  console.log(`[email] canal ativo — checando ${config.EMAIL.USER} a cada ${(config.EMAIL.INTERVALO_MS || 60000) / 1000}s.`);
  rodar();
}

function statusCanal() {
  return { ...saude, varredura: { ...varredura }, habilitado: config.EMAIL.HABILITADO, usuario: config.EMAIL.USER, host: config.EMAIL.HOST };
}

// ===== Varredura sob demanda ("revise tudo e procure currículos") =====
// Revisa TODOS os e-mails do período (lidos e não lidos) com o mesmo funil do canal.
const varredura = { ativo: false, dias: 0, examinados: 0, coletados: 0, iniciado_em: null, terminado_em: null, erro: null };

// A estrutura tem algum anexo de verdade? (sem baixar a fonte — fase 1 é leve)
function temAnexoUtil(bs) {
  let achou = false;
  (function anda(n) {
    if (!n || achou) return;
    if ((n.disposition || '').toLowerCase() === 'attachment') { achou = true; return; }
    (n.childNodes || []).forEach(anda);
  })(bs);
  return achou;
}

function varrer(processarCurriculo, dias) {
  if (varredura.ativo) throw new Error('Já existe uma varredura em andamento — aguarde terminar.');
  if (!config.EMAIL.HABILITADO) throw new Error('Canal de e-mail desligado — configure usuário/senha e salve primeiro.');
  if (!ImapFlow) throw new Error('Dependência imapflow ausente — rode npm install.');
  varredura.ativo = true; varredura.dias = dias;
  varredura.examinados = 0; varredura.coletados = 0;
  varredura.iniciado_em = new Date(); varredura.terminado_em = null; varredura.erro = null;

  (async () => {
    const client = new ImapFlow({
      host: config.EMAIL.HOST, port: config.EMAIL.PORT_IMAP, secure: true,
      auth: { user: config.EMAIL.USER, pass: config.EMAIL.PASS }, logger: false,
      connectTimeout: TIMEOUT_MS, idleTimeout: TIMEOUT_MS
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      try {
        const desde = new Date(Date.now() - dias * 86400000);
        // FASE 1 (leve): só uid + estrutura — separa quem tem anexo de verdade.
        const comAnexo = [];
        for await (const msg of client.fetch({ since: desde }, { uid: true, bodyStructure: true })) {
          varredura.examinados++;
          if (temAnexoUtil(msg.bodyStructure)) comAnexo.push(msg.uid);
        }
        // FASE 2: baixa um a um (fora do fetch) e aplica filtro + anexoAceito.
        for (const uid of comAnexo) {
          const um = await client.fetchOne(uid, { source: true }, { uid: true });
          if (!um || !um.source) continue;
          const parsed = await simpleParser(um.source);
          if (!interessa(parsed)) continue;
          const remetente = parsed.from && parsed.from.text ? parsed.from.text : '';
          let n = 0;
          for (const att of parsed.attachments || []) {
            if (!anexoAceito(att) || !att.content) continue;
            const ext = extPorMime(att.contentType, att.filename);
            const nome = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}${ext || '.bin'}`;
            fs.writeFileSync(path.join(PASTA_UPLOADS, nome), att.content);
            processarCurriculo({ arquivo: nome, mimetype: att.contentType, origem: 'email', contato: remetente }).catch(() => {});
            n++;
          }
          if (n) {
            varredura.coletados += n;
            await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
            console.log(`[email/varredura] ${n} currículo(s) de ${remetente}`);
          }
        }
      } finally {
        lock.release();
        await client.logout();
      }
      console.log(`[email/varredura] concluída: ${varredura.examinados} examinado(s), ${varredura.coletados} currículo(s). A deduplicação por nome evita repetidos.`);
    } catch (e) {
      varredura.erro = e.message;
      console.error('[email/varredura] falhou:', e.message);
    } finally {
      varredura.ativo = false;
      varredura.terminado_em = new Date();
    }
  })();
}

// Tela do TI salvou credenciais novas: aplica e religa o loop na hora, sem restart.
function reiniciarCanal(processarCurriculo) {
  console.log('[email] configuração alterada pela tela — religando o canal.');
  iniciar(processarCurriculo);
}

module.exports = { iniciar, reiniciarCanal, statusCanal, varrer };
