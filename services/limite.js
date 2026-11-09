// Limite diário de currículos LIDOS (extração bem-sucedida) pela IA.
// Protege o orçamento de tokens e dá previsibilidade de custo. Persistido em disco,
// reseta sozinho na virada do dia (horário LOCAL). Configurável por LIMITE_CV_DIA no .env.
const fs = require('fs');
const path = require('path');

const ARQ = path.join(__dirname, '..', 'data', 'limite-diario.json');
const LIMITE = Math.max(1, parseInt(process.env.LIMITE_CV_DIA || '120', 10) || 120);

// Data local YYYY-MM-DD (não UTC — o dia vira à meia-noite de Brasília, não às 21h).
function hoje() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function ler() {
  try {
    const d = JSON.parse(fs.readFileSync(ARQ, 'utf8'));
    if (d && d.dia === hoje()) return { dia: d.dia, processados: d.processados || 0 };
  } catch (_) { /* sem arquivo ainda ou dia virou */ }
  return { dia: hoje(), processados: 0 };
}

function gravar(d) {
  try { fs.writeFileSync(ARQ, JSON.stringify(d)); } catch (_) {}
}

// Estado para a tela (dashboard).
function estado() {
  const d = ler();
  return {
    dia: d.dia,
    processados: d.processados,
    limite: LIMITE,
    restante: Math.max(0, LIMITE - d.processados),
    atingido: d.processados >= LIMITE
  };
}

// Ainda pode ler mais um hoje?
function podeProcessar() {
  return ler().processados < LIMITE;
}

// Registra uma leitura bem-sucedida no total do dia. Retorna o novo total.
function registrar() {
  const d = ler();
  d.processados += 1;
  gravar(d);
  return d.processados;
}

module.exports = { estado, podeProcessar, registrar, LIMITE };
