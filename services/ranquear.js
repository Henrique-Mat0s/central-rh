const { completar, parseJSON } = require('./ia');
const config = require('../config');
const iaConfig = require('./ia-config');

const LOTE = 10;

// Prompt base fixo do sistema (exibido na tela "Prompt da IA" para transparência).
const BASE_INSTRUCOES =
  'Você é um analista de RH. Avalie a aderência de cada candidato à vaga, ' +
  'com base APENAS nos dados fornecidos. Responda APENAS com um objeto JSON válido no formato:\n' +
  '{"resultados":[{"indice":0,"nota":0,"resumo":"","pontos_fortes":[],"lacunas":[],"recomendacao":"Entrevistar"}]}\n' +
  'Regras: "indice" é o número do candidato na lista; "nota" é inteiro de 0 a 100; ' +
  '"recomendacao" deve ser exatamente "Entrevistar", "Talvez" ou "Descartar". ' +
  'Seja objetivo e justo; não invente qualificações. Uma entrada por candidato.';

// Montado a cada triagem: critérios gerais + do setor da vaga (tela do TI, sem restart).
function instrucoes(vaga) {
  let txt = BASE_INSTRUCOES;
  const cfg = iaConfig.ler();
  const geral = (cfg.geral || '').trim();
  if (geral) txt += '\nCRITÉRIOS GERAIS DA EMPRESA (pesam na nota e na recomendação): ' + geral;
  const setor = vaga && vaga.setor;
  const doSetor = setor && (cfg.setores[setor] || '').trim();
  if (doSetor) txt += `\nCRITÉRIOS DO SETOR ${setor.toUpperCase()} (esta vaga é deste setor): ` + doSetor;
  return txt;
}

function candidatoResumido(c) {
  const d = c.dados || {};
  return {
    nome: d.nome || c.nome || 'Sem nome',
    cargo_pretendido: d.cargo_pretendido || '',
    anos_experiencia: d.anos_experiencia || 0,
    cidade: d.cidade || '',
    habilidades: d.habilidades || [],
    idiomas: d.idiomas || [],
    resumo: d.resumo || '',
    experiencias: (d.experiencias || []).map(e => `${e.cargo} @ ${e.empresa} (${e.periodo})`),
    formacoes: (d.formacoes || []).map(f => `${f.nivel} ${f.curso} - ${f.instituicao}`)
  };
}

function descreverVaga(vaga) {
  return [
    `Título: ${vaga.titulo}`,
    vaga.setor ? `Setor: ${vaga.setor}` : '',
    vaga.senioridade ? `Senioridade: ${vaga.senioridade}` : '',
    vaga.local ? `Local: ${vaga.local}` : '',
    `Requisitos e descrição:\n${vaga.descricao || ''}`,
    vaga.habilidades && vaga.habilidades.length ? `Habilidades desejadas: ${vaga.habilidades.join(', ')}` : ''
  ].filter(Boolean).join('\n');
}

async function ranquearLote(vaga, candidatos) {
  const lista = candidatos
    .map((c, i) => `Candidato #${i}:\n${JSON.stringify(candidatoResumido(c))}`)
    .join('\n\n');
  const prompt =
    `VAGA:\n${descreverVaga(vaga)}\n\n` +
    `CANDIDATOS (avalie cada um pelo índice indicado):\n${lista}\n\n` +
    'Retorne o JSON com uma avaliação para cada candidato, usando o mesmo índice numérico.';

  const resp = await completar({
    max_tokens: 6000,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: instrucoes(vaga) },
      { role: 'user', content: prompt }
    ]
  }, { pool: 'triagem' });
  const texto = resp.choices && resp.choices[0] && resp.choices[0].message.content;
  return parseJSON(texto).resultados || [];
}

// onProgress(feitos, total) é chamado após CADA lote — alimenta a barra de progresso da tela.
async function ranquear(vaga, candidatos, onProgress) {
  const mapa = {};
  let feitos = 0;
  for (let i = 0; i < candidatos.length; i += LOTE) {
    const fatia = candidatos.slice(i, i + LOTE);
    const resultados = await ranquearLote(vaga, fatia);
    for (const r of resultados) {
      const cand = fatia[r.indice];
      if (cand) {
        mapa[cand._id] = {
          nota: r.nota, resumo: r.resumo,
          pontos_fortes: r.pontos_fortes, lacunas: r.lacunas, recomendacao: r.recomendacao
        };
      }
    }
    feitos += fatia.length;
    if (typeof onProgress === 'function') { try { onProgress(feitos, candidatos.length); } catch (_) {} }
  }
  return mapa;
}

module.exports = { ranquear, BASE_INSTRUCOES };
