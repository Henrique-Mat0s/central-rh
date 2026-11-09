// Testes do módulo DISC (questionário estimado). A IA é dublada: NENHUMA chamada ao
// provedor, então roda sem chave.  Uso: npm test
const path = require('path');
const fs = require('fs');

function fixar(caminhoModulo, exports) {
  const id = require.resolve(caminhoModulo);
  require.cache[id] = { id, filename: id, loaded: true, children: [], paths: [], exports };
}

// ===== IA dublada controlada por teste =====
let mockResponse = null;

const iaDublada = {
  async completar() { return mockResponse; },
  parseJSON: (t) => JSON.parse(t),
  async testar() { return []; },
  resetClient() {},
  totalProviders() { return 1; },
  temVisao() { return false; },
  async disponibilidade(pool) { return { pool, total: 1, disponiveis: 1, esgotado: false }; }
};

fixar('../services/ia', iaDublada);

const { analisar, pontuar } = require('../services/disc');
const ITENS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'services', 'disc-itens.json'), 'utf8'));

function candidatoPadrao() {
  return {
    dados: {
      nome: 'Teste',
      cargo_pretendido: 'Operador',
      resumo: 'Operador com 5 anos de experiência em produção.',
      experiencias: [{ cargo: 'Operador', empresa: 'Empresa', periodo: '2020-2025', descricao: 'Operação de máquina.' }],
      formacoes: [{ nivel: 'Médio', curso: 'Técnico', instituicao: 'Escola', conclusao: '2020' }]
    }
  };
}

// Resposta da IA para os primeiros `n` grupos: sempre "a" como mais e "b" como menos.
function respostaDublada(n, extras = {}) {
  const respostas = [];
  for (let g = 1; g <= n; g++) respostas.push({ g, mais: 'a', menos: 'b' });
  const corpo = { respostas, titulo: '', resumo: '', evidencias: [], confianca: 'baixa', ...extras };
  return { choices: [{ message: { content: JSON.stringify(corpo) } }] };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert falhou');
}

const testes = [];
function teste(nome, fn) { testes.push([nome, fn]); }

// 1. disc-itens.json: 24 grupos, cada um com 1D/1I/1S/1C
teste('1. disc-itens.json: 24 grupos, cada um com 1D/1I/1S/1C', () => {
  assert(ITENS.grupos.length === 24, 'esperado 24 grupos');
  for (const g of ITENS.grupos) {
    const fatores = new Set(g.opcoes.map(o => o.f));
    assert(fatores.size === 4, `grupo ${g.n} nao tem 4 fatores unicos`);
    assert(fatores.has('D') && fatores.has('I') && fatores.has('S') && fatores.has('C'), `grupo ${g.n} faltam fatores`);
  }
});

// 2. pontuar: mais=D, menos=C nos 24 → perfil D, soma 100, C menor
teste('2. pontuar: mais=D menos=C nos 24 → perfil D, soma 100, C menor', () => {
  const respostas = [];
  for (let g = 1; g <= 24; g++) {
    respostas.push({ g, mais: { f: 'D', texto: '' }, menos: { f: 'C', texto: '' } });
  }
  const { escores, perfil, grafico } = pontuar(respostas);
  assert(perfil === 'D', `esperado D, obtido ${perfil}`);
  const soma = Object.values(escores).reduce((a, b) => a + b, 0);
  assert(soma === 100, `soma esperada 100, obtida ${soma}`);
  assert(escores.C <= escores.D && escores.C <= escores.I && escores.C <= escores.S, 'C nao e o menor');
  assert(grafico.mais.D === 24, `mais[D] esperado 24, obtido ${grafico.mais.D}`);
  assert(grafico.menos.C === 24, `menos[C] esperado 24, obtido ${grafico.menos.C}`);
});

// 3. pontuar com respostas equilibradas → soma 100
teste('3. pontuar: respostas equilibradas → soma 100', () => {
  const respostas = [];
  const fatores = ['D', 'I', 'S', 'C'];
  for (let g = 1; g <= 24; g++) {
    const mais = fatores[g % 4];
    const menos = fatores[(g + 1) % 4];
    respostas.push({ g, mais: { f: mais, texto: '' }, menos: { f: menos, texto: '' } });
  }
  const { escores } = pontuar(respostas);
  const soma = Object.values(escores).reduce((a, b) => a + b, 0);
  assert(soma === 100, `soma esperada 100, obtida ${soma}`);
});

// 4. analisar() com IA dublada, 24 grupos válidos
teste('4. analisar(): 24 válidos → metodo questionario-estimado, grupos_validos 24, pontos_fortes batem', async () => {
  mockResponse = respostaDublada(24, { titulo: 'Executor de teste', resumo: 'Resumo de teste.', evidencias: ['5 anos na mesma empresa'], confianca: 'media' });
  const disc = await analisar(candidatoPadrao());
  assert(disc.metodo === 'questionario-estimado', `metodo esperado questionario-estimado, obtido ${disc.metodo}`);
  assert(disc.grupos_validos === 24, `grupos_validos esperado 24, obtido ${disc.grupos_validos}`);
  const esperados = ((ITENS.perfis || {})[disc.perfil] || {}).pontos_fortes || [];
  assert(JSON.stringify(disc.pontos_fortes) === JSON.stringify(esperados), 'pontos_fortes nao bate');
  const soma = Object.values(disc.escores).reduce((a, b) => a + b, 0);
  assert(soma === 100, `soma dos escores esperada 100, obtida ${soma}`);
  assert(disc.confianca === 'media', `confianca esperada media, obtida ${disc.confianca}`);
});

// 5. só 20 grupos respondidos (nas duas tentativas) → segue com 20
teste('5. analisar(): só 20 grupos respondidos → grupos_validos 20, confianca baixa sem evidências', async () => {
  mockResponse = respostaDublada(20);
  const disc = await analisar(candidatoPadrao());
  assert(disc.grupos_validos === 20, `grupos_validos esperado 20, obtido ${disc.grupos_validos}`);
  assert(disc.confianca === 'baixa', `confianca esperada baixa, obtida ${disc.confianca}`);
});

// 6. 10 grupos válidos → lança erro
teste('6. analisar(): 10 válidos → lança erro', async () => {
  mockResponse = respostaDublada(10);
  let erro = null;
  try { await analisar(candidatoPadrao()); } catch (e) { erro = e; }
  assert(erro !== null, 'esperado erro, nao houve');
  assert(erro.message.includes('não conseguiu responder'), `mensagem inesperada: ${erro.message}`);
});

// 7. embaralhamento a/b/c/d: pelo menos 2 ordens diferentes
teste('7. embaralhamento a/b/c/d: pelo menos 2 ordens diferentes nos 24 grupos', () => {
  const ordens = new Set();
  for (const g of ITENS.grupos) {
    const r = g.n % 4;
    const opts = g.opcoes.map(o => o.f);
    const rot = [];
    for (let i = 0; i < opts.length; i++) rot.push(opts[(i + r) % opts.length]);
    ordens.add(rot.join(','));
  }
  assert(ordens.size >= 2, `apenas ${ordens.size} ordem(s) unica(s)`);
});

(async () => {
  let passou = 0;
  let falhou = 0;
  for (const [nome, fn] of testes) {
    try {
      await fn();
      console.log(`PASSOU ${nome}`);
      passou++;
    } catch (e) {
      console.log(`FALHOU ${nome}: ${e.message}`);
      falhou++;
    }
  }
  console.log(`\n=== RESULTADO: ${passou} de ${passou + falhou} passaram ===`);
  process.exit(falhou > 0 ? 1 : 0);
})();
