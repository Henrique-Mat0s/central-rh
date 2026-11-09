// Contador de currículos DESCARTADOS — arquivos que a IA não conseguiu ler e que o
// sistema apaga (registro no banco + arquivo em disco) em vez de deixar acumulando
// como "falha" na lista de perfis.
// Persistido em data/descartados.json para sobreviver a restart: é esse total que a
// barra "Taxa de análise da IA" mostra no painel.
const fs = require('fs');
const path = require('path');

const ARQ = path.join(__dirname, '..', 'data', 'descartados.json');
// Últimos descartes guardados: rastro de quem mandou o CV (origem/contato), para o RH
// conseguir pedir o arquivo de novo se for o caso. O registro em si já foi apagado.
const HIST_MAX = 30;

function vazio() { return { total: 0, ultimo_em: null, motivos: {}, ultimos: [] }; }

function ler() {
  try {
    const d = JSON.parse(fs.readFileSync(ARQ, 'utf8'));
    return {
      total: d.total || 0,
      ultimo_em: d.ultimo_em || null,
      motivos: d.motivos || {},
      ultimos: Array.isArray(d.ultimos) ? d.ultimos : []
    };
  } catch (_) { return vazio(); }
}

function gravar(d) {
  try {
    fs.mkdirSync(path.dirname(ARQ), { recursive: true });
    fs.writeFileSync(ARQ, JSON.stringify(d, null, 2), 'utf8');
  } catch (e) {
    console.error('[descartados] falha ao gravar o contador:', e.message);
  }
}

// Mensagem de erro inteira polui o agrupamento por motivo — corta no essencial.
function resumirMotivo(motivo) {
  const m = String(motivo || 'Falha desconhecida').replace(/\s+/g, ' ').trim();
  return m.length > 80 ? m.slice(0, 80) + '…' : m;
}

// Registra UM descarte. Retorna o novo total acumulado.
function registrar({ motivo, arquivo, origem, contato } = {}) {
  const d = ler();
  const chave = resumirMotivo(motivo);
  d.total += 1;
  d.motivos[chave] = (d.motivos[chave] || 0) + 1;
  d.ultimo_em = new Date().toISOString();
  d.ultimos.unshift({ em: d.ultimo_em, arquivo: arquivo || '', origem: origem || '', contato: contato || '', motivo: chave });
  d.ultimos = d.ultimos.slice(0, HIST_MAX);
  gravar(d);
  return d.total;
}

// Estado para a tela (dashboard).
function estado() { return ler(); }

module.exports = { registrar, estado, resumirMotivo };
