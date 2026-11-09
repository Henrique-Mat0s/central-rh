const path = require('path');

// MIME -> extensão de arquivo, para os canais salvarem o currículo corretamente.
const MAPA = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/jpeg': '.jpg'
};

const EXTS_OK = ['.pdf', '.doc', '.docx', '.png', '.webp', '.jpg', '.jpeg'];

// Resolve a extensão pelo MIME; se não bater, tenta pelo nome original do anexo.
function extPorMime(mime, nomeOriginal) {
  if (MAPA[mime]) return MAPA[mime];
  const ext = path.extname(nomeOriginal || '').toLowerCase();
  if (EXTS_OK.includes(ext)) return ext === '.jpeg' ? '.jpg' : ext;
  if ((mime || '').startsWith('image/')) return '.jpg';
  return '';
}

module.exports = { extPorMime };
