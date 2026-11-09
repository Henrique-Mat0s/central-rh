// Prompts/critérios da IA — critérios gerais + por setor, editáveis pela tela do TI.
// Dado estruturado vive em data/ia-config.json (o .env é só para chave=valor simples).
const fs = require('fs');
const path = require('path');
const config = require('../config');

const ARQ = path.join(__dirname, '..', 'data', 'ia-config.json');

function padrao() {
  return {
    // Semente: aproveita o IA_CRITERIOS do .env se existir (compatibilidade com instalações antigas).
    geral: config.IA_CRITERIOS || '',
    setores: Object.fromEntries(config.SETORES_CURRICULO.map(s => [s, '']))
  };
}

function ler() {
  try {
    const j = JSON.parse(fs.readFileSync(ARQ, 'utf8'));
    return {
      geral: typeof j.geral === 'string' ? j.geral : '',
      // Garante todas as chaves de setor mesmo que a lista oficial mude.
      setores: { ...padrao().setores, ...(j.setores || {}) }
    };
  } catch (_) {
    return padrao();
  }
}

function salvar(novo) {
  const atual = ler();
  const setores = { ...atual.setores };
  if (novo.setores) {
    for (const s of config.SETORES_CURRICULO) {
      if (novo.setores[s] !== undefined) setores[s] = String(novo.setores[s]).trim();
    }
  }
  const doc = {
    geral: novo.geral !== undefined ? String(novo.geral).trim() : atual.geral,
    setores
  };
  fs.mkdirSync(path.dirname(ARQ), { recursive: true });
  fs.writeFileSync(ARQ, JSON.stringify(doc, null, 2), 'utf8');
  return doc;
}

module.exports = { ler, salvar };
