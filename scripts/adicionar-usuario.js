// Cria uma conta de acesso ou troca a senha de uma conta existente.
//   node scripts/adicionar-usuario.js "Nome" "Setor" "senha"
// Rode com o servidor parado (ou reinicie depois): o servidor carrega o banco na
// memória ao subir e não enxerga o que outro processo grava no arquivo.
const config = require('../config');
const { usuarios } = require('../database/init');
const { gerarHash } = require('../services/senha');

const [,, nome, setor, senha] = process.argv;

if (!nome || !setor || !senha) {
  console.log('Uso: node scripts/adicionar-usuario.js "Nome" "Setor" "senha"');
  console.log(`Setores com acesso: ${config.SETORES.join(', ')}`);
  process.exit(1);
}

const nome_lower = nome.trim().toLowerCase();

usuarios.findOne({ nome_lower }, (err, existente) => {
  if (existente) {
    console.log(`Usuário "${nome}" já existe. Atualizando senha...`);
    usuarios.update({ nome_lower }, { $set: { senha: gerarHash(senha) } }, {}, () => {
      console.log('Senha atualizada.');
      process.exit(0);
    });
    return;
  }

  usuarios.insert({ nome: nome.trim(), nome_lower, setor, senha: gerarHash(senha), criado_em: new Date() }, (err2, novo) => {
    if (err2) { console.error('Erro:', err2); process.exit(1); }
    console.log(`Usuário criado: ${novo.nome} | Setor: ${novo.setor}`);
    process.exit(0);
  });
});
