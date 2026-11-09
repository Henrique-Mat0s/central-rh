// Carrega dados de demonstração no banco local, para a tela não abrir vazia:
// duas contas (RH e TI), três vagas, oito candidatos fictícios e uma triagem pronta.
//
//   npm run demo                 grava (ou regrava) os dados de demonstração
//   npm run demo -- --remover    apaga só o que este script criou
//
// A senha das contas vem de DEMO_SENHA no .env; sem ela, o script sorteia uma e mostra
// no console. Nada aqui tem senha fixa no código.
// Rode com o servidor PARADO: o servidor carrega o banco na memória ao subir e não
// enxerga o que outro processo grava nos arquivos.
require('dotenv').config();
const crypto = require('crypto');
const { usuarios, candidatos, vagas, ranqueamentos } = require('../database/init');
const { gerarHash } = require('../services/senha');
const ficticios = require('./dados-ficticios');

const CONTAS = [
  { nome: 'RH Demo', setor: 'RH' },
  { nome: 'TI Demo', setor: 'TI' }
];

const remover = (colecao, query) => new Promise((resolve, reject) =>
  colecao.remove(query, { multi: true }, (e, n) => (e ? reject(e) : resolve(n))));
const inserir = (colecao, docs) => new Promise((resolve, reject) =>
  colecao.insert(docs, (e, novos) => (e ? reject(e) : resolve(novos))));

async function limpar() {
  const n = {
    ranqueamentos: await remover(ranqueamentos, { demo: true }),
    candidatos: await remover(candidatos, { demo: true }),
    vagas: await remover(vagas, { demo: true }),
    usuarios: await remover(usuarios, { demo: true })
  };
  return n;
}

async function principal() {
  const apagados = await limpar();
  if (process.argv.includes('--remover')) {
    console.log('Dados de demonstração removidos:', apagados);
    return;
  }

  const senhaDoEnv = process.env.DEMO_SENHA;
  const senha = senhaDoEnv || crypto.randomBytes(9).toString('base64url');

  await inserir(usuarios, CONTAS.map(c => ({
    nome: c.nome, nome_lower: c.nome.toLowerCase(), setor: c.setor,
    senha: gerarHash(senha), demo: true, criado_em: new Date()
  })));
  const cands = await inserir(candidatos, ficticios.candidatos());
  const vs = await inserir(vagas, ficticios.vagas());
  const rks = await inserir(ranqueamentos, ficticios.ranqueamentos());

  console.log(`Dados de demonstração gravados: ${cands.length} candidatos, ${vs.length} vagas, ${rks.length} notas de triagem.`);
  console.log('Contas criadas (o login é por setor):');
  for (const c of CONTAS) console.log(`  setor ${c.setor}  ->  ${c.nome}`);
  console.log(senhaDoEnv
    ? 'Senha das duas contas: a que está em DEMO_SENHA no .env.'
    : `Senha das duas contas (sorteada agora, anote): ${senha}`);
  console.log('Todos os nomes, e-mails e telefones são fictícios.');
}

principal().then(() => process.exit(0)).catch(e => { console.error('Falhou:', e.message); process.exit(1); });
