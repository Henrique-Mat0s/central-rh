const fs = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, '..', '.env');

// Chaves de recrutamento que o TI edita pela interface.
const CHAVES = [
  'GROQ_API_KEY', 'GROQ_BASE_URL', 'MODELO_IA', 'IA_CRITERIOS',
  'EMAIL_HOST', 'EMAIL_PORT', 'EMAIL_USER', 'EMAIL_PASS', 'EMAIL_INTERVALO_MS', 'EMAIL_FILTRO',
  'WHATSAPP_GRUPO_NOME', 'WHATSAPP_AUTOINICIAR'
];

// Campos secretos que NUNCA voltam ao navegador (GET /config/dados os devolve vazios). Como
// o formulário não os tem preenchidos, ele reenvia string vazia; vazio significa "não mexer",
// para não apagar a senha/chave real ao salvar qualquer outra coisa na tela.
const SEGREDOS = ['EMAIL_PASS', 'GROQ_API_KEY'];

function lerEnv() {
  const atual = {};
  if (fs.existsSync(ENV_PATH)) {
    for (const linha of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
      const t = linha.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf('=');
      if (i === -1) continue;
      atual[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
  }
  return atual;
}

function salvarEnv(novos) {
  const atual = lerEnv();
  for (const [k, v] of Object.entries(novos)) {
    if (!CHAVES.includes(k)) continue;
    if (v === undefined || v === null) continue;
    if (SEGREDOS.includes(k) && String(v).trim() === '') continue;
    atual[k] = String(v);
  }
  const linhas = ['# Central RH: configuração de recrutamento (editado pela tela do TI).'];
  for (const k of CHAVES) if (atual[k] !== undefined) linhas.push(`${k}=${atual[k]}`);
  for (const [k, v] of Object.entries(atual)) if (!CHAVES.includes(k)) linhas.push(`${k}=${v}`);
  fs.writeFileSync(ENV_PATH, linhas.join('\n') + '\n', 'utf8');
}

module.exports = { lerEnv, salvarEnv, CHAVES };
