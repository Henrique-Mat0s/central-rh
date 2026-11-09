// Perfil comportamental DISC ESTIMADO a partir do currículo.
// VERSÃO: questionário estimado (24 grupos). A IA marca o adjetivo mais/menos
// representativo em cada grupo; o código faz a conta. É HIPÓTESE para preparar
// a entrevista, não laudo.

const fs = require('fs');
const path = require('path');
const { completar, parseJSON } = require('./ia');
const { textoDoCurriculo } = require('./extrair');

const ITENS = JSON.parse(fs.readFileSync(path.join(__dirname, 'disc-itens.json'), 'utf8'));
const VERSOES = ITENS.versao || 'desconhecida';

const FATORES = ['D', 'I', 'S', 'C'];
const NOMES = {
  D: 'Dominância', I: 'Influência',
  S: 'Estabilidade', C: 'Conformidade'
};

const DEFINICOES = `
D - DOMINANCIA (como a pessoa encara problema e desafio)
  Alto: assume o problema, decide rapido, gosta de meta e resultado, aceita conflito,
  busca autonomia e comando. Sinais no CV: promocao a lideranca, "implantei", "reduzi",
  "reestruturei", numeros de resultado, trocas de emprego buscando cargo maior,
  empreendedorismo, funcoes de supervisao/coordenacao/vendas externas.
  Baixo: prefere seguir orientacao, evita atrito, espera direcionamento.

I - INFLUENCIA (como a pessoa lida com PESSOAS e persuasao)
  Alto: comunicativo, convence, gosta de contato e de exposicao, cria rede. Sinais no CV:
  vendas, atendimento, telemarketing, treinamento, representacao comercial, recrutamento,
  texto do curriculo escrito de forma calorosa/pessoal, cursos de oratoria e relacionamento.
  Baixo: reservado, prefere trabalho tecnico/individual, curriculo seco e direto.

S - ESTABILIDADE (ritmo e constancia)
  Alto: constante, paciente, leal, bom em rotina e em equipe, resiste a mudanca brusca.
  Sinais no CV: MUITO tempo na mesma empresa, crescimento lento e interno, funcoes de
  apoio, producao, almoxarifado, cuidado/servico, poucas trocas de emprego.
  Baixo: gosta de variedade e urgencia, muitas trocas, projetos curtos.

C - CONFORMIDADE (regra, precisao e detalhe)
  Alto: preciso, metodico, segue norma e procedimento, gosta de dado e conferencia.
  Sinais no CV: qualidade, inspecao, metrologia, ISO, NRs, contabilidade, fiscal,
  conferencia, manutencao, tecnico, certificacoes, curriculo muito organizado, datas e
  numeros exatos, formacao tecnica.
  Baixo: informal com regra, foco no resultado e nao no processo, tolera improviso.
`.trim();

const PROMPT_DISC = path.join(__dirname, '..', 'prompts', 'disc.txt');
function regrasExtras() {
  try { return fs.readFileSync(PROMPT_DISC, 'utf8').trim(); } catch (_) { return ''; }
}

const INSTRUCOES =
  'Você é psicólogo organizacional do setor de RH de uma empresa. ' +
  'Recebe um currículo e estima o PROVÁVEL perfil comportamental DISC do candidato.\n\n' +
  'REGRA MAIS IMPORTANTE: o candidato NÃO respondeu a nenhum questionário. Você está ' +
  'inferindo a partir de indícios do currículo. Portanto: nunca escreva como se fosse um ' +
  'teste aplicado, nunca afirme traço sem indício, e rebaixe a confiança quando o ' +
  'currículo for curto, genérico ou só uma lista de cargos.\n\n' +
  'OS QUATRO FATORES:\n' + DEFINICOES + '\n\n' +
  'Responda APENAS com um objeto JSON válido, sem texto fora do JSON, exatamente com estas chaves:\n' +
  JSON.stringify({
    respostas: ITENS.grupos.map(g => ({ g: g.n, mais: '', menos: '' })),
    titulo: '', resumo: '', evidencias: [], confianca: ''
  }) + '\n\n' +
  'Regras de preenchimento:\n' +
  '- "respostas": 24 itens, um por grupo (g de 1 a 24). "mais" é a letra (a/b/c/d) que MAIS descreve o candidato; "menos" é a que MENOS descreve. mais≠menos.\n' +
  '- Marque pelo que o CURRÍCULO sustenta.\n' +
  '- "titulo": nome curto do perfil combinado, em português.\n' +
  '- "resumo": 2 a 3 frases sobre como essa pessoa provavelmente trabalha. Use linguagem de probabilidade ("tende a", "provavelmente"), nunca de certeza.\n' +
  '- "evidencias": 2 a 4 fatos TIRADOS DO CURRÍCULO que sustentam a leitura. Só o que está escrito lá; se não houver evidência, devolva lista vazia e confiança "baixa".\n' +
  '- "confianca": exatamente "baixa", "media" ou "alta". "alta" só com currículo rico em trajetória e descrição de atividades; lista seca de cargos é "baixa".\n\n' +
  'Nunca use nome, sexo, idade ou cidade do candidato como base do perfil — só trajetória ' +
  'profissional, funções, formação e a forma como o currículo foi escrito.\n\n' +
  'QUESTIONÁRIO (cada grupo tem 4 adjetivos, rotulados a/b/c/d na ordem embaralhada):\n' +
  ITENS.grupos.map(g => {
    const r = g.n % 4;
    const opts = g.opcoes.map(o => o.f);
    const rot = [];
    for (let i = 0; i < opts.length; i++) rot.push(opts[(i + r) % opts.length]);
    const labels = ['a', 'b', 'c', 'd'];
    const linhas = rot.map((f, i) => `${labels[i]}) ${g.opcoes.find(o => o.f === f).texto}`).join('\n');
    return `Grupo ${g.n}:\n${linhas}`;
  }).join('\n\n');

const LIMITE_TEXTO = 9000;
function enxugar(texto) {
  const t = (texto || '').trim();
  return t.length > LIMITE_TEXTO ? t.slice(0, LIMITE_TEXTO) + '\n[texto truncado por tamanho]' : t;
}

function textoDosDados(c) {
  const d = c.dados || {};
  const linhas = [
    `Cargo pretendido: ${d.cargo_pretendido || '—'}`,
    `Anos de experiência: ${d.anos_experiencia || 0}`,
    `Escolaridade: ${d.escolaridade || '—'}`,
    `Setor: ${d.setor || '—'}`,
    d.resumo ? `Resumo do currículo: ${d.resumo}` : '',
    (d.habilidades || []).length ? `Habilidades: ${d.habilidades.join(', ')}` : '',
    (d.idiomas || []).length ? `Idiomas: ${d.idiomas.join(', ')}` : '',
    '',
    'Experiências:',
    ...(d.experiencias || []).map(e => `- ${e.cargo || ''} @ ${e.empresa || ''} (${e.periodo || ''}) ${e.descricao || ''}`.trim()),
    '',
    'Formações:',
    ...(d.formacoes || []).map(f => `- ${f.nivel || ''} ${f.curso || ''} — ${f.instituicao || ''} (${f.conclusao || ''})`.trim())
  ];
  return linhas.filter(Boolean).join('\n');
}

function normalizarEscores(bruto) {
  const e = {};
  let soma = 0;
  for (const f of FATORES) {
    const n = Math.max(0, Math.round(Number((bruto || {})[f]) || 0));
    e[f] = n; soma += n;
  }
  if (!soma) return { D: 25, I: 25, S: 25, C: 25 };
  let acumulado = 0;
  for (const f of FATORES) {
    e[f] = Math.round((e[f] / soma) * 100);
    acumulado += e[f];
  }
  if (acumulado !== 100) {
    const maior = FATORES.reduce((a, b) => (e[a] >= e[b] ? a : b));
    e[maior] = Math.max(0, e[maior] + (100 - acumulado));
  }
  return e;
}

function ordenar(escores) {
  return [...FATORES].sort((a, b) => escores[b] - escores[a]);
}

const CONFIANCAS = new Set(['baixa', 'media', 'alta']);
function normalizarConfianca(v) {
  const t = String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  return CONFIANCAS.has(t) ? t : 'baixa';
}

function lista(v, max) {
  if (!Array.isArray(v)) return [];
  return v.map(x => String(x || '').trim()).filter(Boolean).slice(0, max);
}

// ===== Questionário =====
function mapaRotacao(grupo) {
  const r = grupo.n % 4;
  const opts = grupo.opcoes.map(o => o.f);
  const rot = [];
  for (let i = 0; i < opts.length; i++) rot.push(opts[(i + r) % opts.length]);
  const labels = ['a', 'b', 'c', 'd'];
  const mapa = {};
  rot.forEach((f, i) => { mapa[labels[i]] = f; });
  return { mapa, texto: rot.map((f, i) => `${labels[i]}) ${grupo.opcoes.find(o => o.f === f).texto}`).join('\n') };
}

function validarRespostas(respostas) {
  if (!Array.isArray(respostas)) return [];
  const validos = [];
  const vistos = new Set();
  for (const r of respostas) {
    const g = Number(r.g);
    if (g < 1 || g > 24) continue;
    if (vistos.has(g)) continue;
    if (!['a', 'b', 'c', 'd'].includes(r.mais)) continue;
    if (!['a', 'b', 'c', 'd'].includes(r.menos)) continue;
    if (r.mais === r.menos) continue;
    vistos.add(g);
    validos.push(r);
  }
  return validos;
}

function mergeUnique(existing, novos) {
  const merged = [...existing];
  const vistos = new Set(existing.map(r => r.g));
  for (const r of novos) {
    if (!vistos.has(r.g)) { merged.push(r); vistos.add(r.g); }
  }
  return merged;
}

// Pontua a partir das respostas validadas (com fator resolvido).
function pontuar(respostasComFator) {
  const mais = { D: 0, I: 0, S: 0, C: 0 };
  const menos = { D: 0, I: 0, S: 0, C: 0 };
  const N = respostasComFator.length;

  for (const r of respostasComFator) {
    if (r.mais && r.mais.f) mais[r.mais.f]++;
    if (r.menos && r.menos.f) menos[r.menos.f]++;
  }

  const liquido = {};
  const bruto = {};
  for (const f of FATORES) {
    liquido[f] = mais[f] - menos[f];
    bruto[f] = liquido[f] + N;
  }

  const escores = normalizarEscores(bruto);
  const ordem = ordenar(escores);
  const perfil = ordem[0];
  const secundario = escores[ordem[1]] > 0 && ordem[1] !== perfil ? ordem[1] : '';

  return { escores, perfil, secundario, grafico: { mais, menos, liquido } };
}

// ===== Analisa UM candidato =====
async function analisar(c) {
  let texto = '';
  let base = 'dados';
  if (c.arquivo) {
    try {
      texto = await textoDoCurriculo(path.join(__dirname, '..', 'public', 'uploads', c.arquivo), c.mimetype);
      if (texto) base = 'texto';
    } catch (_) { /* arquivo sumiu ou imagem */ }
  }
  if (!texto) texto = textoDosDados(c);
  if (!texto.trim()) throw new Error('Sem conteúdo suficiente no currículo para estimar o perfil.');

  const extras = regrasExtras();
  const sistema = INSTRUCOES + (extras ? '\n\nAJUSTES DA EMPRESA:\n' + extras : '');

  let respostas = [];
  let tentativas = 0;
  const MAX_TENTATIVAS = 2;
  // Última resposta da IA: título, resumo, evidências e confiança saem dela depois do laço.
  let cru = {};

  while (respostas.length < 24 && tentativas < MAX_TENTATIVAS) {
    const r = await completar({
      max_tokens: 3000,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: sistema },
        { role: 'user', content: `CURRÍCULO${base === 'dados' ? ' (campos já extraídos — o arquivo original não está disponível)' : ''}:\n\n${enxugar(texto)}\n\nResponda o questionário no formato JSON pedido.` }
      ]
    }, { pool: 'triagem' });

    tentativas++;

    cru = parseJSON(r.choices && r.choices[0] && r.choices[0].message.content) || {};
    const novos = validarRespostas(cru.respostas);
    if (novos.length > 0) respostas = mergeUnique(respostas, novos);
  }

  if (respostas.length < 18) {
    throw new Error('A IA não conseguiu responder o questionário DISC.');
  }

  // Resolve fator por rótulo, mantendo o texto do adjetivo.
  const gruposMap = {};
  for (const g of ITENS.grupos) gruposMap[g.n] = g;
  const respostasComFator = respostas.map(r => {
    const g = gruposMap[r.g];
    const { mapa } = mapaRotacao(g);
    return {
      g: r.g,
      mais: { f: mapa[r.mais], texto: g.opcoes.find(o => o.f === mapa[r.mais]).texto },
      menos: { f: mapa[r.menos], texto: g.opcoes.find(o => o.f === mapa[r.menos]).texto }
    };
  });

  const { escores, perfil, secundario, grafico } = pontuar(respostasComFator);
  const perfis = ITENS.perfis || {};
  const p = perfis[perfil] || {};

  return {
    escores,
    perfil,
    perfil_nome: NOMES[perfil],
    secundario,
    secundario_nome: secundario ? NOMES[secundario] : '',
    titulo: String(cru.titulo || '').trim().slice(0, 60),
    resumo: String(cru.resumo || '').trim(),
    pontos_fortes: lista(p.pontos_fortes, 4),
    cuidados: lista(p.cuidados, 4),
    ambiente_ideal: String(p.ambiente_ideal || '').trim(),
    perguntas_entrevista: lista(p.perguntas_entrevista, 3),
    evidencias: lista(cru.evidencias, 4),
    confianca: lista(cru.evidencias, 4).length ? normalizarConfianca(cru.confianca) : 'baixa',
    metodo: 'questionario-estimado',
    versao_itens: VERSOES,
    grafico,
    grupos_validos: respostas.length,
    respostas: respostasComFator,
    base,
    gerado_em: new Date()
  };
}

module.exports = { analisar, pontuar, normalizarEscores, NOMES, FATORES };
