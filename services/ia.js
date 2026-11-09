const OpenAI = require('openai');
const config = require('../config');

// ===== Cadeia de providers de IA, DIVIDIDA POR PROPÓSITO =====
// Cada chave Groq tem limite POR CONTA (não por chave). Para uma coleta pesada de
// currículos não roubar tokens da triagem (e vice-versa), separamos as contas em dois pools:
//   'extracao' -> leitura dos currículos que chegam pelos canais (upload/e-mail/WhatsApp)
//   'triagem'  -> ranqueamento por vaga
// Fonte: GROQ_KEYS_EXTRACAO / GROQ_KEYS_TRIAGEM (cada uma aceita várias chaves por vírgula).
// Sem o split configurado, cai na cadeia combinada antiga (GROQ_API_KEY_2 + GROQ_API_KEY).
// Provedor único (Groq, pela API compatível com a OpenAI). A escala vem de VÁRIAS CONTAS,
// já que o teto de tokens é por conta e não por chave.
let cachePools = {};

function separar(str) {
  return (str || '').split(',').map(s => s.trim()).filter(Boolean);
}

// Nenhum modelo da Groq lê imagem — a cadeia é texto puro (PDF/Word). Mantido como função
// para o extrair.js continuar perguntando em vez de assumir: se um dia entrar um provedor
// com visão, é só esta linha que muda.
function provedorTemVisao(_nome) { return false; }

function mk(nome, key, baseURL, model) {
  return { nome, client: new OpenAI({ apiKey: key, baseURL }), model, visao: provedorTemVisao(nome), key };
}

// Monta (e cacheia) a cadeia de providers para um propósito.
//   pool: 'extracao' | 'triagem' | undefined (combinado / compat)
function provedores(pool) {
  const chave = pool || '_all';
  if (cachePools[chave] && cachePools[chave].length) return cachePools[chave];

  const P = [];
  const gb = config.GROQ.BASE_URL, gm = config.GROQ.MODELO;
  const ext = separar(config.GROQ.KEYS_EXTRACAO);
  const tri = separar(config.GROQ.KEYS_TRIAGEM);

  if (pool === 'extracao' && ext.length) {
    for (const k of ext) P.push(mk('groq-extração', k, gb, gm));
  } else if (pool === 'triagem' && tri.length) {
    for (const k of tri) P.push(mk('groq-triagem', k, gb, gm));
  } else {
    // Sem split (ou pool não especificado): cadeia combinada tradicional.
    for (const k of separar(config.GROQ.API_KEY_2)) P.push(mk('groq-nova', k, gb, gm));
    for (const k of separar(config.GROQ.API_KEY)) P.push(mk('groq-principal', k, gb, gm));
  }
  // Só trava o cache quando de fato há providers (evita ficar preso em [] se chamado cedo).
  if (P.length) cachePools[chave] = P;
  return P;
}

// Há algum provider com visão no pool? (extrair usa para decidir se aceita foto)
function temVisao(pool) { return provedores(pool).some(p => p.visao); }

// Índice rotativo por pool: distribui a carga entre as contas (ROUND-ROBIN) em vez de
// sempre começar pela 1ª — era isso que fazia UMA conta estourar o TPD/TPM sozinha
// enquanto as outras ficavam ociosas. Cada chamada começa na conta seguinte.
let rrIndex = {};

// Chat completion pelo POOL: começa na próxima conta (round-robin) e faz fallback nas
// demais. `params` NÃO deve trazer `model`. opts.pool escolhe a cadeia ('extracao'|'triagem').
// Os gpt-oss são modelos de RACIOCÍNIO: por padrão gastam centenas de tokens "pensando"
// antes de responder, e esses tokens contam no limite diário da conta e no max_tokens
// (risco de truncar o JSON no meio). Extração e triagem são tarefas de formato fixo e não
// precisam disso, então o esforço de raciocínio vai no mínimo. Só se aplica ao gpt-oss.
function ajustarParaModelo(params, model) {
  if (!/gpt-oss/i.test(model || '')) return { ...params, model };
  return { reasoning_effort: 'low', ...params, model };
}

async function completar(params, opts = {}) {
  const pool = opts.pool;
  const primaria = provedores(pool);
  if (!primaria.length) {
    throw new Error('Nenhuma API de IA configurada. Defina GROQ_KEYS_EXTRACAO/GROQ_KEYS_TRIAGEM (ou GROQ_API_KEY) no .env.');
  }
  // Reserva = o OUTRO pool. Só é usada quando TODA a cadeia primária falha (rate-limit/cota).
  // Mantém o isolamento no uso normal, mas aproveita conta ociosa em vez de falhar de vez.
  const outra = pool === 'extracao' ? 'triagem' : (pool === 'triagem' ? 'extracao' : null);
  const reserva = outra ? provedores(outra) : [];

  const chave = pool || '_all';
  const inicio = (rrIndex[chave] = ((rrIndex[chave] || 0) + 1)) % primaria.length;
  let ultimoErro;
  // 1) pool primário, em round-robin
  for (let i = 0; i < primaria.length; i++) {
    const p = primaria[(inicio + i) % primaria.length];
    try {
      return await p.client.chat.completions.create(ajustarParaModelo(params, p.model));
    } catch (e) {
      ultimoErro = e; // próxima conta (rate-limit, cota, chave inválida, etc.)
    }
  }
  // 2) reserva (outro pool) — chega aqui só se a cadeia primária inteira falhou
  for (const p of reserva) {
    try {
      return await p.client.chat.completions.create(ajustarParaModelo(params, p.model));
    } catch (e) {
      ultimoErro = e;
    }
  }
  throw ultimoErro || new Error('Todas as APIs de IA falharam.');
}

// Lista única (sem repetir chave) de todos os providers configurados, com o papel de cada um.
function todosProviders() {
  const temSplit = separar(config.GROQ.KEYS_EXTRACAO).length || separar(config.GROQ.KEYS_TRIAGEM).length;
  const pools = temSplit ? ['extracao', 'triagem'] : [undefined];
  const vistos = new Set();
  const out = [];
  for (const pool of pools) {
    for (const p of provedores(pool)) {
      const id = p.nome + '|' + p.key;
      if (!vistos.has(id)) { vistos.add(id); out.push(p); }
    }
  }
  return out;
}

// Testa cada provider (1 token). Usado pela tela do TI — mostra o papel (extração/triagem).
async function testar() {
  const provs = todosProviders();
  const out = [];
  for (const p of provs) {
    try {
      await p.client.chat.completions.create({
        model: p.model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }]
      });
      out.push({ nome: p.nome, model: p.model, ok: true, detalhe: 'OK' });
    } catch (e) {
      out.push({ nome: p.nome, model: p.model, ok: false, detalhe: e.message });
    }
  }
  return out;
}

function totalProviders() { return todosProviders().length; }

// Disponibilidade do POOL hoje: por conta, checa se ainda há orçamento diário (TPD) para
// uma requisição do tamanho de uma triagem (~6k reservados). 429 = sem saldo (NÃO consome
// tokens); sucesso custa ~poucos tokens (peço só "ok"). Usado pela tela de Vagas & Triagem.
async function disponibilidade(pool) {
  const provs = provedores(pool);
  let disponiveis = 0;
  for (const p of provs) {
    try {
      await p.client.chat.completions.create({ model: p.model, max_tokens: 6000, messages: [{ role: 'user', content: 'responda apenas: ok' }] });
      disponiveis++;
    } catch (_) { /* 429/sem saldo hoje — conta esgotada */ }
  }
  return { pool, total: provs.length, disponiveis, esgotado: provs.length > 0 && disponiveis === 0 };
}

function resetClient() { cachePools = {}; }

function parseJSON(texto) {
  if (!texto) throw new Error('A IA retornou resposta vazia.');
  let t = texto.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  return JSON.parse(t);
}

module.exports = {
  completar,
  testar,
  parseJSON,
  resetClient,
  totalProviders,
  temVisao,
  disponibilidade
};
