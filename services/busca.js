// Motor de BUSCA GLOBAL (backend puro, sem dependências externas).
// Normaliza acentos/maiúsculas, quebra a consulta em termos (AND entre termos,
// OR entre campos), aplica sinônimos (bidirecionais) e ranqueia por campo.
const fs = require('fs');
const path = require('path');

const ARQ_SINONIMOS = path.join(__dirname, '..', 'data', 'sinonimos.json');

// Pesos por campo onde o termo casou (whole-word vale o dobro do substring).
const PESOS = {
  nome: 100,
  cargo_pretendido: 60,
  habilidades: 45,
  setor: 25,
  cidade: 25,
  experiencias: 20,
  resumo: 10,
  idiomas: 10
};

let _sinCache = null; // { mapa, aviso }
let _sinCarregado = false;

// Remove acentos + baixa caixa. "Logística" -> "logistica".
function normalizar(x) {
  return String(x == null ? '' : x)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

// Quebra a consulta em termos normalizados (descarta < 2 chars).
function termosBusca(termoBruto) {
  return String(termoBruto || '')
    .split(/[\s,]+/)
    .map(normalizar)
    .filter(t => t.length >= 2);
}

// Lê e converte o sinonimos.json em um mapa termo -> [formas do grupo].
// Bidirecional: digitar "soldador" também acha "solda" (e vice-versa).
function carregarSinonimos() {
  if (_sinCarregado) return _sinCache;
  _sinCarregado = true;
  try {
    const j = JSON.parse(fs.readFileSync(ARQ_SINONIMOS, 'utf8'));
    const mapa = {};
    for (const [chave, lista] of Object.entries(j || {})) {
      const formas = [chave, ...(Array.isArray(lista) ? lista : [])].map(normalizar);
      const unicas = [...new Set(formas)];
      for (const f of unicas) mapa[f] = unicas;
    }
    _sinCache = { mapa, aviso: null };
  } catch (e) {
    // Nunca derruba a busca por causa do arquivo de sinônimos.
    _sinCache = { mapa: {}, aviso: 'sinonimos.json ausente/inválido — buscando sem sinônimos' };
    console.warn('[busca] ' + _sinCache.aviso);
  }
  return _sinCache;
}

function expandirTermo(t, mapa) {
  return mapa[t] || [t];
}

function casarFormaNoTexto(forma, textoNorm) {
  // Whole-word: forma isolada por não-alfanuméricos (ou borda).
  const wb = new RegExp('(^|[^a-z0-9])' + escapeRegex(forma) + '([^a-z0-9]|$)');
  if (wb.test(textoNorm)) return 2; // vale o dobro
  if (textoNorm.includes(forma)) return 1; // substring
  return 0;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Campos normalizados de um candidato.
function camposCandidato(c) {
  const d = c.dados || {};
  const habilidades = (d.habilidades || []).join(' ');
  const idiomas = (d.idiomas || []).join(' ');
  const exp = (d.experiencias || []).map(e => `${e.cargo || ''} ${e.empresa || ''}`).join(' ');
  return {
    nome: normalizar(c.nome),
    cargo_pretendido: normalizar(d.cargo_pretendido),
    habilidades: normalizar(habilidades),
    setor: normalizar(d.setor),
    cidade: normalizar(d.cidade),
    experiencias: normalizar(exp),
    resumo: normalizar(d.resumo),
    idiomas: normalizar(idiomas)
  };
}

// Retorna a pontuação bruta (0 se não casar) para um candidato.
// REGRA: AND entre termos — CADA grupo de termo precisa casar em ALGUM campo.
// Se algum grupo não casa, o candidato pontua 0 (não entra no resultado).
function pontuarCandidato(campos, gruposTermo) {
  let raw = 0;
  for (const grupo of gruposTermo) { // cada grupo = [formas] de um termo
    let grupoRaw = 0;
    for (const [campo, peso] of Object.entries(PESOS)) {
      const texto = campos[campo] || '';
      if (!texto) continue;
      let melhor = 0;
      for (const forma of grupo) {
        const m = casarFormaNoTexto(forma, texto);
        if (m > melhor) melhor = m;
      }
      if (melhor) grupoRaw += peso * melhor;
    }
    if (grupoRaw === 0) return 0; // este termo não casou em nenhum campo -> fora (AND)
    raw += grupoRaw;
  }
  return raw;
}

function camposVaga(v) {
  return normalizar([v.titulo, v.descricao, (v.habilidades || []).join(' '), v.setor].join(' '));
}

// Função principal. colecoes = { candidatos:[], vagas:[], triadosPorVaga?:{} }
function buscar(termoBruto, colecoes, limite) {
  const termos = termosBusca(termoBruto);
  const vazio = { termos, total_candidatos: 0, candidatos: [], vagas: [], habilidades: [] };
  if (!termos.length) return vazio;

  const { mapa } = carregarSinonimos();
  const gruposTermo = termos.map(t => expandirTermo(t, mapa));

  const lista = (colecoes && colecoes.candidatos) || [];
  const matched = [];
  for (const c of lista) {
    const campos = camposCandidato(c);
    const raw = pontuarCandidato(campos, gruposTermo);
    if (raw > 0) {
      const d = c.dados || {};
      matched.push({
        _id: c._id,
        nome: c.nome || '',
        cargo_pretendido: d.cargo_pretendido || '',
        cidade: d.cidade || '',
        anos_experiencia: d.anos_experiencia || 0,
        setor: d.setor || '',
        status: c.status || '',
        _raw: raw,
        _orig: c,
        _recebido: c.recebido_em ? new Date(c.recebido_em).getTime() : 0
      });
    }
  }

  // Normaliza 0-100 pelo maior raw do conjunto.
  const maxRaw = matched.reduce((m, x) => Math.max(m, x._raw), 0);
  for (const x of matched) x.score = maxRaw > 0 ? Math.round((x._raw / maxRaw) * 100) : 0;

  matched.sort((a, b) => (b.score - a.score) || (b._recebido - a._recebido));
  const total_candidatos = matched.length;
  const candidatos = matched.slice(0, Math.max(1, limite || 6)).map(({ _raw, _orig, _recebido, ...rest }) => rest);

  // Vagas: mesmo AND-entre-termos, OR-entre-campos.
  const vs = (colecoes && colecoes.vagas) || [];
  const triadosPorVaga = (colecoes && colecoes.triadosPorVaga) || {};
  const vagasOut = [];
  for (const v of vs) {
    const texto = camposVaga(v);
    let ok = true;
    for (const grupo of gruposTermo) {
      let grupoOk = false;
      for (const forma of grupo) {
        if (casarFormaNoTexto(forma, texto)) { grupoOk = true; break; }
      }
      if (!grupoOk) { ok = false; break; }
    }
    if (ok) vagasOut.push({
      _id: v._id,
      titulo: v.titulo || '',
      senioridade: v.senioridade || '',
      setor: v.setor || '',
      status: v.status || '',
      triados: triadosPorVaga[v._id] || 0
    });
  }

  // Habilidades: agrega das DOS candidatos que casaram, top 8 por contagem.
  // Agrupa pela chave NORMALIZADA (remove acento + baixa caixa) para não dividir
  // o chip (ex.: "Logística" + "logistica" => 1 item), mas guarda as GRAFIAS
  // ORIGINAIS de cada grupo. O rótulo devolvido = grafia MAIS FREQUENTE do grupo
  // (empate -> primeira que apareceu); a contagem = soma do grupo inteiro.
  const matchedIds = new Set(matched.map(m => m._id));
  const gruposHab = {}; // normalizar(h) -> { total, orig: { grafiaOriginal: contagem } }
  // Itera a lista ORIGINAL (ordem dos dados), não o `matched` já ordenado por
  // score/recebido_em — assim o desempate de grafia segue a ORDEM DO DADO de
  // origem (a primeira grafia que aparece no currículo), preservando a
  // capitalização (ex.: "Logística"/"NR-12" em vez de "logistica"/"nr-12").
  const origem = (colecoes && colecoes.candidatos) || [];
  for (const c of origem) {
    if (!matchedIds.has(c._id)) continue;
    const hs = ((c.dados) || {}).habilidades || [];
    for (const h of hs) {
      const key = normalizar(h);
      if (!key) continue;
      const grafia = String(h == null ? '' : h).trim();
      if (!grafia) continue;
      if (!gruposHab[key]) gruposHab[key] = { total: 0, orig: {} };
      const g = gruposHab[key];
      g.total += 1;
      g.orig[grafia] = (g.orig[grafia] || 0) + 1;
    }
  }
  const habilidades = Object.values(gruposHab)
    .map(g => {
      let nome = '';
      let max = -1;
      for (const [grafia, c] of Object.entries(g.orig)) {
        if (c > max) { max = c; nome = grafia; }
      }
      return { nome, contagem: g.total };
    })
    .sort((a, b) => b.contagem - a.contagem)
    .slice(0, 8);

  return { termos, total_candidatos, candidatos, vagas: vagasOut.slice(0, 4), habilidades };
}

// ---- Sinônimos: conversão texto <-> JSON (tela do TI) ----
function sinonimosParaTexto(json) {
  const linhas = [];
  for (const [chave, lista] of Object.entries(json || {})) {
    const vals = Array.isArray(lista) ? lista.filter(Boolean).join(', ') : '';
    linhas.push(`${chave}: ${vals}`);
  }
  return linhas.join('\n');
}

function textoParaSinonimos(txt) {
  const json = {};
  for (const linha of String(txt || '').split('\n')) {
    const i = linha.indexOf(':');
    if (i < 0) continue;
    const chave = linha.slice(0, i).trim().toLowerCase();
    const vals = linha.slice(i + 1).split(',').map(s => s.trim()).filter(Boolean);
    if (!chave) continue;
    json[chave] = vals;
  }
  return json;
}

function lerSinonimosJSON() {
  try { return JSON.parse(fs.readFileSync(ARQ_SINONIMOS, 'utf8')) || {}; }
  catch (_) { return {}; }
}

function gravarSinonimosTexto(txt) {
  const json = textoParaSinonimos(txt);
  fs.mkdirSync(path.dirname(ARQ_SINONIMOS), { recursive: true });
  fs.writeFileSync(ARQ_SINONIMOS, JSON.stringify(json, null, 2), 'utf8');
  _sinCarregado = false; // força recarregar o cache na próxima busca
  return { ok: true };
}

module.exports = {
  normalizar,
  termosBusca,
  buscar,
  carregarSinonimos,
  sinonimosParaTexto,
  textoParaSinonimos,
  lerSinonimosJSON,
  gravarSinonimosTexto
};
