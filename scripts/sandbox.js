// SANDBOX — o sistema inteiro rodando sem tocar em nada real. Não é uma maquete: sobe as
// rotas e a tela DE VERDADE (routes/recrutamento.js + public/recrutamento.html). O que muda
// são três peças, trocadas por dublês antes de qualquer require do sistema:
//
//   1. database/init.js        -> NeDB EM MEMÓRIA com candidatos fictícios. O banco real
//                                 (database/*.db) não é aberto, lido nem escrito.
//   2. services/ia.js          -> respostas fixas plausíveis. Nenhuma chamada ao provedor de
//                                 IA, então funciona sem chave e não gasta cota.
//   3. ingest/whatsapp-baileys -> dublê inerte. Nenhum socket de WhatsApp é aberto.
//
// Além disso: login dispensado (sessão de TI já pronta), canais de e-mail/WhatsApp não
// sobem, limparNaoProcessados() NÃO roda (é ela que apaga currículo não lido) e qualquer
// gravação em /recrutamento/config/* é bloqueada — senão a tela do TI escreveria no .env real.
// O que continua indo para o disco: arquivo enviado pela tela do sandbox é gravado em
// public/uploads e a leitura dele conta no limite diário (data/limite-diario.json).
//
// Rodar:  npm run sandbox   ->  http://localhost:4060
// Parar:  Ctrl+C
//
// Como NÃO HÁ LOGIN, o sandbox escuta só na própria máquina (127.0.0.1). Para abrir na
// rede (HOST=0.0.0.0) lembre que qualquer pessoa entra sem senha: os dados são inventados
// e a gravação de configuração está bloqueada, mas não deixe no ar depois de olhar.

require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..');
const PORTA = parseInt(process.env.SANDBOX_PORT || '4060', 10) || 4060;
const HOST = process.env.HOST || '127.0.0.1';

// O upload real grava em public/uploads; a pasta precisa existir (quem cria no sistema
// de verdade é o database/init.js, que aqui é substituído).
fs.mkdirSync(path.join(RAIZ, 'public', 'uploads'), { recursive: true });
fs.mkdirSync(path.join(RAIZ, 'data'), { recursive: true });

// ===== 1. Banco em memória =====
const Datastore = require('@seald-io/nedb');
const bancos = {
  usuarios: new Datastore(),      // sem `filename` = só memória, nada toca o disco
  candidatos: new Datastore(),
  vagas: new Datastore(),
  ranqueamentos: new Datastore()
};
bancos.ranqueamentos.ensureIndex({ fieldName: 'chave', unique: true });

function fixar(caminhoModulo, exports) {
  const id = require.resolve(caminhoModulo);
  require.cache[id] = { id, filename: id, loaded: true, children: [], paths: [], exports };
}
fixar('../database/init', bancos);

// ===== 2. IA dublada =====
// Devolve JSON no mesmo formato que o provedor devolveria, escolhido pelo prompt de sistema.
// O perfil DISC é sorteado de forma DETERMINÍSTICA a partir do texto do currículo: o mesmo
// candidato sempre cai no mesmo arquétipo, senão "Refazer" viraria roleta e daria a falsa
// impressão de que a IA é instável.
function semente(txt) {
  let h = 0;
  for (let i = 0; i < txt.length; i++) h = (h * 31 + txt.charCodeAt(i)) >>> 0;
  return h;
}

const ITENS_DISC = JSON.parse(fs.readFileSync(path.join(RAIZ, 'services', 'disc-itens.json'), 'utf8'));
const FATORES = ['D', 'I', 'S', 'C'];
const ARQUETIPOS = [
  { forte: 'D', apoio: 'I', fraco: 'C', titulo: 'Executor de resultado', resumo: 'Tende a assumir a frente do problema e a cobrar resultado rápido. Provavelmente se incomoda com processo longo e rende mais com meta clara e autonomia para decidir.' },
  { forte: 'I', apoio: 'S', fraco: 'D', titulo: 'Comunicador de apoio', resumo: 'Tende a resolver por conversa antes de escalar e circula bem entre setores. Perfil provavelmente mais confortável em equipe do que em decisão solitária.' },
  { forte: 'S', apoio: 'C', fraco: 'D', titulo: 'Constante de rotina', resumo: 'Perfil provavelmente estável e de ritmo previsível, com apego a procedimento. Tende a render bem em posto fixo com padrão definido.' },
  { forte: 'C', apoio: 'S', fraco: 'I', titulo: 'Analista metódico', resumo: 'Tende a trabalhar por dado e conferência, com atenção a norma e registro. Provavelmente prefere fechar a informação antes de se comprometer com um número.' }
];

// Rótulo (a/b/c/d) que corresponde a um fator num grupo — mesma rotação do services/disc.js.
function rotuloDoFator(grupo, fator) {
  const r = grupo.n % 4;
  const ordem = grupo.opcoes.map(o => o.f);
  for (let i = 0; i < ordem.length; i++) if (ordem[(i + r) % ordem.length] === fator) return 'abcd'[i];
  return 'a';
}

// Responde o questionário de 24 grupos como o services/disc.js espera: na maioria dos
// grupos marca o fator forte do arquétipo como "mais" e o fraco como "menos".
function discFalso(texto) {
  const s = semente(texto);
  const a = ARQUETIPOS[s % ARQUETIPOS.length];
  const respostas = ITENS_DISC.grupos.map(g => {
    const mais = (s >> (g.n % 13)) % 4 === 0 ? a.apoio : a.forte; // ~1 em 4 vai para o traço de apoio
    const resto = FATORES.filter(f => f !== mais);
    // ~2 em 3 grupos rejeitam o fator fraco; o resto varia, para o gráfico não zerar um fator.
    const menos = (resto.includes(a.fraco) && (s >> (g.n % 11)) % 3 !== 0) ? a.fraco : resto[(s + g.n) % resto.length];
    return { g: g.n, mais: rotuloDoFator(g, mais), menos: rotuloDoFator(g, menos) };
  });
  const confs = ['alta', 'media', 'media', 'baixa'];
  return {
    respostas, titulo: a.titulo, resumo: a.resumo,
    evidencias: ['Trajetória descrita no currículo', 'Tempo de permanência nos empregos anteriores', 'Vocabulário usado para descrever as próprias funções'],
    confianca: confs[(s >> 5) % confs.length]
  };
}

function triagemFalsa(texto) {
  // Uma avaliação por "Candidato #n" citado no prompt do ranqueador.
  const indices = [...texto.matchAll(/Candidato #(\d+)/g)].map(m => parseInt(m[1], 10));
  const resultados = indices.map(i => {
    const n = 35 + ((semente(texto + i) % 60));
    return {
      indice: i, nota: n,
      resumo: n >= 70 ? 'Aderência boa ao que a vaga pede.' : (n >= 45 ? 'Aderência parcial — falta parte dos requisitos.' : 'Perfil distante do que a vaga pede.'),
      pontos_fortes: n >= 45 ? ['Experiência no setor', 'Disponibilidade de horário'] : ['Disponibilidade de horário'],
      lacunas: n >= 70 ? [] : ['Sem a formação técnica pedida'],
      recomendacao: n >= 70 ? 'Entrevistar' : (n >= 45 ? 'Talvez' : 'Descartar')
    };
  });
  return { resultados };
}

const iaDublada = {
  async completar(params) {
    const sistema = String((params.messages[0] || {}).content || '');
    const ultima = params.messages[params.messages.length - 1] || {};
    const usuario = typeof ultima.content === 'string' ? ultima.content : JSON.stringify(ultima.content);
    let payload;
    if (/DISC/.test(sistema)) payload = discFalso(usuario);
    else if (/Avalie a aderência/.test(sistema)) payload = triagemFalsa(usuario);
    else payload = { nome: 'Currículo de teste', email: '', telefone: '', cidade: '', cargo_pretendido: '', resumo: '', anos_experiencia: 0, habilidades: [], idiomas: [], experiencias: [], formacoes: [] };
    await new Promise(r => setTimeout(r, 900)); // dá tempo de ver o estado "carregando"
    return { choices: [{ message: { content: JSON.stringify(payload) } }] };
  },
  parseJSON: (t) => JSON.parse(t),
  async testar() { return [{ nome: 'sandbox (dublê)', model: 'sem-provedor', ok: true, detalhe: 'IA dublada — nenhuma chamada real.' }]; },
  resetClient() {},
  totalProviders() { return 1; },
  temVisao() { return false; },
  async disponibilidade(pool) { return { pool, total: 1, disponiveis: 1, esgotado: false }; }
};
fixar('../services/ia', iaDublada);

// ===== 3. WhatsApp inerte =====
fixar('../ingest/whatsapp-baileys', {
  async iniciar() {},
  status: () => ({ ativo: false, autenticado: false, motivo: 'sandbox', grupo: null, grupos_visiveis: [] }),
  async desconectar() {}, async desvincular() {}, async redefinirGrupo() {},
  async varrerHistorico() { return 'Sandbox: canal desligado.'; },
  async getQrPng() { return null; }, getQrString: () => null
});

// ===== Dados fictícios =====
// Os mesmos de `npm run demo`, mais dois registros nos estados de espera que existem no
// sistema real ("Aguardando IA" e "Aguardando limite diário").
const ficticios = require('./dados-ficticios');

function montarCandidatos() {
  const docs = ficticios.candidatos('c');
  const agora = new Date();
  const espera = (id, campos) => ({
    _id: id, origem: 'upload', contato_origem: '', arquivo: null, mimetype: 'application/pdf',
    status: 'Novo', processado: false, erro: null, dados: null,
    recebido_em: agora, atualizado_em: agora, ...campos
  });
  docs.push(espera('c-espera-ia', { nome: 'Aguardando IA', aguardando_ia: true, motivo_espera: 'Nenhuma API de IA configurada.' }));
  docs.push(espera('c-espera-limite', { nome: 'Aguardando limite diário', aguardando_limite: true }));
  return docs;
}

// ===== App =====
const express = require('express');
const session = require('express-session');
const config = require('../config');

const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({ secret: crypto.randomBytes(32).toString('hex'), resave: false, saveUninitialized: true }));

// Login dispensado: toda requisição já chega como TI (é o setor que enxerga tudo,
// inclusive a aba Configuração e o card "Taxa de análise da IA").
app.use((req, _res, next) => {
  req.session.usuario = { id: 'sandbox', nome: 'Sandbox', setor: 'TI' };
  next();
});

// Trava de segurança do sandbox: a tela do TI tem botões que ESCREVEM no .env real
// (services/configuracao.js) e que mandam varrer e-mail/WhatsApp de verdade. No sandbox
// nada disso pode passar — só leitura.
app.use('/recrutamento/config', (req, res, next) => {
  if (req.method === 'GET') return next();
  res.status(423).json({ erro: 'Sandbox: gravação de configuração bloqueada (não mexe no .env real).' });
});

app.get('/auth/me', (req, res) => res.json(req.session.usuario));
app.get('/auth/setores', (_req, res) => res.json(config.SETORES));
app.get('/auth/logout', (_req, res) => res.redirect('/recrutamento'));

// A tela vem do disco, com um selo fixo avisando que é sandbox — para ninguém confundir
// esta janela com o sistema de verdade.
const SELO = `
<style>
  #sbx { position:fixed; left:14px; bottom:14px; z-index:9999; display:flex; align-items:center; gap:8px;
         font-family:var(--fonte); font-size:10px; font-weight:700; letter-spacing:.1em;
         text-transform:uppercase; padding:8px 14px; border-radius:999px; cursor:default;
         color:var(--destaque); background:var(--card); border:1px dashed var(--destaque); box-shadow:var(--sombra-sm); }
  #sbx b { color:var(--texto-2); font-weight:600; letter-spacing:0; text-transform:none; font-size:10.5px; }
</style>
<div id="sbx" title="Banco em memória, IA dublada, WhatsApp e e-mail desligados.">
  sandbox <b>dados fictícios · porta ${PORTA}</b>
</div>`;

app.get(['/', '/recrutamento'], (_req, res) => {
  const html = fs.readFileSync(path.join(RAIZ, 'public', 'recrutamento.html'), 'utf8');
  res.type('html').send(html.replace('</body>', SELO + '\n</body>'));
});
app.use(express.static(path.join(RAIZ, 'public')));

// As rotas REAIS do módulo (já enxergando os dublês acima).
app.use('/recrutamento', require('../routes/recrutamento'));

// Semeia e sobe.
const semear = (colecao, docs) => new Promise((resolve, reject) => colecao.insert(docs, e => (e ? reject(e) : resolve())));
(async () => {
  const cands = montarCandidatos();
  const vs = ficticios.vagas('v');
  await semear(bancos.candidatos, cands);
  await semear(bancos.vagas, vs);
  await semear(bancos.ranqueamentos, ficticios.ranqueamentos('v', 'c'));
  app.listen(PORTA, HOST, () => {
    console.log(`\n  Sandbox do Central RH:  http://localhost:${PORTA}/recrutamento`);
    console.log(`  ${cands.length} candidatos fictícios · ${vs.length} vagas · SEM LOGIN (escutando em ${HOST})`);
    console.log('  Banco em memória · IA dublada · WhatsApp e e-mail desligados');
    console.log('  Ctrl+C para parar.\n');
  });
})().catch(e => { console.error('Sandbox não subiu:', e.message); process.exit(1); });
