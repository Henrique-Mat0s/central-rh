const express = require('express');
const router = express.Router();
const { usuarios } = require('../database/init');
const config = require('../config');
const { conferir, igualSegura } = require('../services/senha');

router.get('/setores', (req, res) => res.json(config.SETORES));

// Sem auto-cadastro: as contas são criadas pelo TI com scripts/adicionar-usuario.js.
// Não existe rota pública de registro.

router.post('/login', (req, res) => {
  const { nome, setor, senha } = req.body;
  if (!senha || (!nome && !setor)) return res.status(400).json({ erro: 'Preencha todos os campos.' });

  // Login por setor (tela atual): conta do setor no banco ou senha definida no .env.
  if (setor && !nome) {
    if (!config.SETORES.includes(setor)) return res.status(400).json({ erro: 'Setor inválido.' });

    const entrar = (usuario) => {
      req.session.usuario = usuario;
      if (usuario.setor === 'TI') req.session.ti = true;
      res.json({ sucesso: true, destino: '/recrutamento' });
    };

    return usuarios.find({ setor }, (err, contas) => {
      const usuario = (contas || []).find(u => conferir(senha, u.senha));
      if (usuario) {
        return entrar({ id: usuario._id, nome: usuario.nome, setor: usuario.setor });
      }
      // ADMIN_SENHA (.env) abre o TI. Sem ela configurada, este caminho não existe.
      if (setor === 'TI' && igualSegura(senha, config.ADMIN.senha)) {
        return entrar({ id: 'admin', nome: 'TI', setor: 'TI' });
      }
      // A senha compartilhada NÃO abre o TI: o TI só entra por usuário do banco ou
      // pela ADMIN_SENHA (linhas acima). Senão, quem sabe a senha de setor viraria TI.
      if (setor !== 'TI' && igualSegura(senha, config.SENHA_SETORES)) {
        return entrar({ id: 'setor:' + setor, nome: setor, setor });
      }
      res.status(401).json({ erro: 'Senha incorreta para este setor.' });
    });
  }

  // Login por nome de usuário (aceito pela API; a tela usa o login por setor).
  const nome_lower = String(nome).trim().toLowerCase();

  usuarios.findOne({ nome_lower }, (err, usuario) => {
    if (!usuario || !conferir(senha, usuario.senha)) {
      return res.status(401).json({ erro: 'Nome ou senha incorretos.' });
    }
    req.session.usuario = { id: usuario._id, nome: usuario.nome, setor: usuario.setor };
    if (usuario.setor === 'TI') req.session.ti = true;
    res.json({ sucesso: true });
  });
});

router.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/login'); });

router.get('/me', (req, res) => {
  if (!req.session.usuario) return res.status(401).json({ erro: 'Não autenticado.' });
  res.json(req.session.usuario);
});

module.exports = router;
