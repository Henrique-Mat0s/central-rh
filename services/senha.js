// Senhas de usuário: scrypt com sal aleatório por conta. O banco guarda só
// "scrypt$<sal>$<derivada>", nunca a senha.
const crypto = require('crypto');

const TAMANHO = 64;

function gerarHash(senha) {
  const sal = crypto.randomBytes(16).toString('hex');
  const derivada = crypto.scryptSync(String(senha), sal, TAMANHO).toString('hex');
  return `scrypt$${sal}$${derivada}`;
}

function conferir(senha, guardado) {
  const [algoritmo, sal, derivada] = String(guardado || '').split('$');
  if (algoritmo !== 'scrypt' || !sal || !derivada) return false;
  const esperado = Buffer.from(derivada, 'hex');
  const obtido = crypto.scryptSync(String(senha), sal, esperado.length);
  return esperado.length === obtido.length && crypto.timingSafeEqual(esperado, obtido);
}

// Compara uma senha digitada com a senha fixa do .env sem vazar tempo de comparação.
// Senha de referência vazia (não configurada) nunca confere.
function igualSegura(digitada, referencia) {
  if (!referencia || !digitada) return false;
  const a = crypto.createHash('sha256').update(String(digitada)).digest();
  const b = crypto.createHash('sha256').update(String(referencia)).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { gerarHash, conferir, igualSegura };
