// ═══════════════════════════════════════════════════════
// Contas e sessão. Substitui supabaseClient.auth.
//
// O que NÃO existe e não é fingido: confirmação de e-mail no cadastro.
// Redefinição de senha por e-mail existe (rotas /esqueci e /redefinir).
// ═══════════════════════════════════════════════════════

const express = require('express');
const crypto = require('node:crypto');
const { db } = require('../db');
const {
  criarSenha, conferirSenha, abrirSessao, fecharSessao,
  usuarioDaSessao, exigirLogin, lerCookie
} = require('../sessao');
const limite = require('../limite');
const { limitar } = limite;

const router = express.Router();

// Senha guardada com scrypt custa ~70ms para conferir, o que ja e um freio
// natural — mas freio de CPU nao e limite: com paralelismo, o atacante testa
// milhares por minuto. Cinco por minuto por IP transforma um dicionario de
// 10 mil senhas em 33 horas de tentativa contra UMA conta.
//
// O teto vale para tentativa CERTA tambem, de proposito: se a senha certa
// passasse livre, bastaria intercalar um acerto conhecido para zerar o
// contador e varrer a vontade.
const limiteLogin = limitar({
  escopo: 'auth-entrar', max: 5, janelaMs: 60_000,
  mensagem: 'Muitas tentativas de acesso. Espere um minuto e tente de novo.'
});

// Cadastro tem teto mais largo e janela mais longa: ninguem abre dez contas por
// engano, e sem isto uma unica maquina enche a tabela de usuarios.
const limiteCadastro = limitar({
  escopo: 'auth-registrar', max: 10, janelaMs: 60 * 60_000,
  mensagem: 'Muitos cadastros a partir deste endereço. Tente de novo mais tarde.'
});

// O mesmo mínimo que a tela de cadastro anuncia (auth.js do front).
const MIN_SENHA = 8;
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Fronteira de confiança: validar aqui, não só na tela. O que chega no corpo
// pode nunca ter passado por um formulário.
function validar(email, senha) {
  if (!email || !EMAIL_OK.test(email)) return 'E-mail inválido.';
  if (!senha || String(senha).length < MIN_SENHA) {
    return `A senha precisa ter ao menos ${MIN_SENHA} caracteres.`;
  }
  return null;
}

const publico = (u) => ({ id: u.id, email: u.email, is_admin: !!u.is_admin });

// Salt fixo para o caso de e-mail inexistente: o hash roda mesmo assim, senão
// a resposta rápida para "não existe" e lenta para "senha errada" entregaria,
// pelo relógio, quem tem conta — exatamente o que a mensagem igual esconde.
const SALT_FANTASMA = '0'.repeat(32);

// ── Cadastro ────────────────────────────────────────────────────────────
router.post('/registrar', limiteCadastro, async (req, res) => {
  const email = String(req.body.email || '').trim();
  const senha = req.body.senha;

  const erro = validar(email, senha);
  if (erro) return res.status(400).json({ erro });

  // O hash vem ANTES da checagem de duplicado e da contagem de contas: depois
  // do `await` não pode haver nada assíncrono até o insert. Senão dois
  // cadastros simultâneos passariam juntos pela checagem — e, num banco vazio,
  // os dois nasceriam admin.
  const { salt, senha_hash } = await criarSenha(String(senha));

  const existe = db.prepare('select id from users where email = ?').get(email);
  if (existe) return res.status(409).json({ erro: 'already registered' });

  const user = {
    id: crypto.randomUUID(),
    email,
    // Primeira conta do banco vira admin. Sem isso não haveria como chegar na
    // tela de administração num banco recém-criado, e a alternativa seria um
    // usuário-semente com senha fixa no código.
    is_admin: db.prepare('select count(*) c from users').get().c === 0 ? 1 : 0
  };

  db.prepare(`
    insert into users (id, email, senha_hash, salt, is_admin, criado_em)
    values (?, ?, ?, ?, ?, ?)
  `).run(user.id, user.email, senha_hash, salt, user.is_admin, new Date().toISOString());

  abrirSessao(res, user.id);
  res.status(201).json({ user: publico(user) });
});

// ── Entrar ──────────────────────────────────────────────────────────────
router.post('/entrar', limiteLogin, async (req, res) => {
  const email = String(req.body.email || '').trim();
  const senha = String(req.body.senha || '');

  // O limite por IP acima protege a PORTA; este protege a CONTA. Mil endereços
  // fazendo cinco tentativas cada não encostam no teto por IP — e são cinco mil
  // por minuto contra a mesma senha.
  if (limite.contaBloqueada(email)) {
    return res.status(429).json({
      erro: 'Muitas tentativas nesta conta. Espere uma hora e tente de novo.'
    });
  }

  const u = db.prepare('select * from users where email = ?').get(email);
  const certa = u
    ? await conferirSenha(senha, u.salt, u.senha_hash)
    : (await conferirSenha(senha, SALT_FANTASMA, ''), false);

  // Mesma resposta para e-mail inexistente e senha errada: distinguir os dois
  // transforma o login num verificador de quem tem conta aqui.
  if (!certa) {
    limite.registrarFalhaDeLogin(email);
    return res.status(401).json({ erro: 'Invalid login credentials' });
  }

  // Acerto zera: sem isto, trancar a conta de alguém de fora seria só queimar
  // as tentativas no e-mail dela.
  limite.limparFalhasDeLogin(email);

  db.prepare('update users set ultimo_login = ? where id = ?').run(new Date().toISOString(), u.id);
  abrirSessao(res, u.id);
  res.json({ user: publico(u) });
});

// ── Sair ────────────────────────────────────────────────────────────────
router.post('/sair', (req, res) => {
  fecharSessao(req, res);
  res.json({ ok: true });
});

// ── Quem sou eu ─────────────────────────────────────────────────────────
// Sem sessão devolve 200 com user null, não 401: "não estou logado" é uma
// resposta normal desta rota, e o front a chama justamente para descobrir isso.
router.get('/sessao', (req, res) => {
  res.json({ user: usuarioDaSessao(req) });
});

// ── Trocar a senha (logado) ─────────────────────────────────────────────
router.put('/senha', exigirLogin, limiteLogin, async (req, res) => {
  const senha = req.body.senha;
  if (!senha || String(senha).length < MIN_SENHA) {
    return res.status(400).json({ erro: `A senha precisa ter ao menos ${MIN_SENHA} caracteres.` });
  }

  // A senha ATUAL é cobrada, como na exclusão de conta. Sem isto, uma sessão
  // roubada (ou um XSS) trocaria a senha e trancaria o dono fora da conta.
  const u = db.prepare('select salt, senha_hash from users where id = ?').get(req.usuario.id);
  if (!u || !(await conferirSenha(String(req.body.atual || ''), u.salt, u.senha_hash))) {
    return res.status(401).json({ erro: 'Senha atual incorreta. Nada foi alterado.' });
  }

  const { salt, senha_hash } = await criarSenha(String(senha));
  db.prepare('update users set senha_hash = ?, salt = ? where id = ?')
    .run(senha_hash, salt, req.usuario.id);

  // Trocar a senha derruba as OUTRAS sessões. Quem troca a senha em geral
  // desconfia de que alguém entrou; deixar as sessões antigas vivas anularia
  // o motivo da troca. A sessão atual sobrevive para não deslogar quem pediu.
  db.prepare('delete from sessions where user_id = ? and token != ?')
    .run(req.usuario.id, lerCookie(req) || '');

  res.json({ ok: true });
});

// ── Esqueci a senha ─────────────────────────────────────────────────────
//
// O link vai por e-mail e leva um token de uso único que vence em 1 hora.
// O token viaja na hash (#redefinir?token=), que o navegador não manda ao
// servidor nem no Referer: não fica em log de acesso nem vaza para outro site.

const VALIDADE_LINK_MS = 60 * 60_000;

// Endereço do link vem da configuração, NUNCA do Host da requisição. Se viesse
// do Host, bastaria pedir a redefinição da conta de alguém com
// `Host: site-do-atacante`: a pessoa clicaria num e-mail legítimo e entregaria
// o token a esse site.
const APP_URL = (process.env.APP_URL || `http://localhost:${Number(process.env.PORT) || 3000}`)
  .replace(/\/+$/, '');

if (process.env.HTTPS && (!process.env.APP_URL || !process.env.RESEND_API_KEY)) {
  console.warn('Aviso: sem APP_URL e RESEND_API_KEY, o link de redefinição de senha não chega ' +
    'ao usuário (sai só no console do servidor). Ver README, "Variáveis de ambiente".');
}

// SHA-256 e não scrypt: o token tem 256 bits aleatórios, ninguém o adivinha
// por dicionário. Hash lento serve para senha, que é escolhida por gente.
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Resend pela API HTTP, com o fetch do Node: um POST não justifica dependência.
// Sem RESEND_API_KEY (rodando local), o link vai para o console de quem roda o
// servidor. Isso não abre porta nova: quem lê esse console já tem o data.db.
async function enviarLinkDeSenha(email, link) {
  const chave = process.env.RESEND_API_KEY;
  if (!chave) {
    console.log(`[redefinir senha] ${email}: ${link}`);
    return;
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_REMETENTE || 'Meus Imóveis <onboarding@resend.dev>',
      to: [email],
      subject: 'Redefinir sua senha — Meus Imóveis',
      text: 'Recebemos um pedido para redefinir a senha da sua conta no Meus Imóveis.\n\n' +
        `Para criar uma senha nova, abra este link (vale por 1 hora e funciona uma vez só):\n${link}\n\n` +
        'Se não foi você, ignore este e-mail. Sua senha atual continua valendo.'
    })
  });
  if (!r.ok) throw new Error(`Resend respondeu ${r.status}: ${await r.text()}`);
}

// Teto por IP: sem ele, a rota vira um jeito de encher a caixa de alguém.
// ponytail: o teto é só por IP, e muitos endereços ainda conseguem mandar
// e-mail em massa para a mesma conta. Se isso acontecer, contar também por
// e-mail, como faz o FALHAS do login (limite.js).
const limiteEsqueci = limitar({
  escopo: 'auth-esqueci', max: 5, janelaMs: 15 * 60_000,
  mensagem: 'Muitos pedidos de redefinição. Espere alguns minutos e tente de novo.'
});

router.post('/esqueci', limiteEsqueci, (req, res) => {
  const email = String(req.body.email || '').trim();
  if (!EMAIL_OK.test(email)) return res.status(400).json({ erro: 'E-mail inválido.' });

  const u = db.prepare('select id, email from users where email = ?').get(email);
  if (u) {
    const token = crypto.randomBytes(32).toString('hex');
    // Só o link mais novo vale. De carona, recolhe os vencidos de todo mundo
    // (o mesmo esquema das sessões: sem agendador).
    db.prepare('delete from senha_tokens where user_id = ? or expira_em < ?')
      .run(u.id, new Date().toISOString());
    db.prepare('insert into senha_tokens (token_hash, user_id, expira_em) values (?, ?, ?)')
      .run(hashToken(token), u.id, new Date(Date.now() + VALIDADE_LINK_MS).toISOString());

    // Sem await, de propósito. Esperar o provedor de e-mail tornaria a resposta
    // lenta só para quem tem conta, e o relógio diria o que a mensagem esconde.
    enviarLinkDeSenha(u.email, `${APP_URL}/app.html#redefinir?token=${token}`)
      .catch(e => console.error('Falha ao enviar o e-mail de redefinição:', e.message));
  }

  // A mesma resposta para quem tem e quem não tem conta. Outra resposta
  // transformaria esta rota num verificador de quem tem conta aqui.
  res.json({ ok: true });
});

router.post('/redefinir', limiteLogin, async (req, res) => {
  const senha = req.body.senha;
  if (!senha || String(senha).length < MIN_SENHA) {
    return res.status(400).json({ erro: `A senha precisa ter ao menos ${MIN_SENHA} caracteres.` });
  }

  // O hash da senha nova sai ANTES da consulta ao token. Depois do await só há
  // código síncrono até apagar o token, então dois envios simultâneos do
  // mesmo link não conseguem usá-lo os dois.
  const { salt, senha_hash } = await criarSenha(String(senha));

  const t = db.prepare(`
    select t.user_id, t.expira_em, u.email, u.is_admin
      from senha_tokens t join users u on u.id = t.user_id
     where t.token_hash = ?
  `).get(hashToken(req.body.token || ''));

  if (!t || new Date(t.expira_em) < new Date()) {
    return res.status(400).json({ erro: 'Este link é inválido ou já venceu. Peça um novo em "Esqueci minha senha".' });
  }

  db.prepare('update users set senha_hash = ?, salt = ? where id = ?').run(senha_hash, salt, t.user_id);
  db.prepare('delete from senha_tokens where user_id = ?').run(t.user_id);
  // Todas as sessões caem. Quem redefine a senha pode ter tido a conta usada
  // por outra pessoa, e uma sessão antiga que continuasse viva anularia a troca.
  db.prepare('delete from sessions where user_id = ?').run(t.user_id);
  // A conta trancada por tentativas erradas destrava. Quem acabou de provar
  // que lê o e-mail da conta é o dono dela.
  limite.limparFalhasDeLogin(t.email);

  abrirSessao(res, t.user_id);
  res.json({ user: publico({ id: t.user_id, email: t.email, is_admin: t.is_admin }) });
});

// ── Excluir a própria conta ─────────────────────────────────────────────
// Substitui a RPC delete_own_account. A senha é cobrada de novo aqui, e não só
// na tela: é a última confirmação antes de um apagamento em cascata.
router.delete('/conta', exigirLogin, limiteLogin, async (req, res) => {
  const senha = String(req.body.senha || '');
  const u = db.prepare('select * from users where id = ?').get(req.usuario.id);

  if (!u || !(await conferirSenha(senha, u.salt, u.senha_hash))) {
    return res.status(401).json({ erro: 'Senha incorreta. Nada foi apagado.' });
  }

  // `on delete cascade` em todas as tabelas leva contratos, imóveis, clientes,
  // financeiro, vistorias, perfil e sessões junto.
  db.prepare('delete from users where id = ?').run(req.usuario.id);
  fecharSessao(req, res);
  res.json({ ok: true });
});

module.exports = router;
