// Banco local em arquivo (NeDB). Uma coleção por arquivo .db nesta pasta:
//   usuarios       contas de acesso (uma por setor ou por pessoa)
//   candidatos     um documento por currículo recebido
//   vagas          vagas abertas, pausadas e encerradas
//   ranqueamentos  nota de triagem por par (vaga, candidato)
// Os arquivos .db contêm dados pessoais e ficam fora do Git (.gitignore).
const fs = require('fs');
const path = require('path');
const Datastore = require('@seald-io/nedb');

const RAIZ = path.join(__dirname, '..');

// Pastas de dados que o resto do sistema dá como existentes: os currículos recebidos
// e os arquivos de estado (limite diário, descartes, prompts, sessão do WhatsApp).
for (const pasta of [path.join(RAIZ, 'public', 'uploads'), path.join(RAIZ, 'data')]) {
  fs.mkdirSync(pasta, { recursive: true });
}

function abrir(nome) {
  return new Datastore({ filename: path.join(__dirname, `${nome}.db`), autoload: true });
}

const usuarios = abrir('usuarios');
const candidatos = abrir('candidatos');
const vagas = abrir('vagas');
const ranqueamentos = abrir('ranqueamentos');

// Um nome de usuário por conta e uma nota por par vaga+candidato (a triagem grava
// com upsert pela chave `${vaga_id}:${candidato_id}`).
usuarios.ensureIndex({ fieldName: 'nome_lower', unique: true });
ranqueamentos.ensureIndex({ fieldName: 'chave', unique: true });

module.exports = { usuarios, candidatos, vagas, ranqueamentos };
