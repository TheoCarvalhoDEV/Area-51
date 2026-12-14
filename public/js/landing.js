// Interação da landing. O conteúdo está todo no HTML; aqui só o que muda:
// o exemplo da prévia (Residencial/Comercial), a demo de máscaras e os passos
// do "Como funciona" que avançam sozinhos.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var parado = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── Prévia do hero ──
  var EXEMPLOS = {
    res: {
      titulo: 'Apto 302 — Ed. Aurora', meta: 'Locação residencial · 30 meses',
      status: 'AGUARDANDO INQUILINO', progresso: '72%',
      legenda: '72% preenchido · faltam 2 campos do inquilino',
      linhas: [['Locatário', 'Maria da Silva'], ['Aluguel', 'R$ 2.450,00'], ['Vencimento', 'Todo dia 10'], ['Reajuste', 'IPCA · anual']]
    },
    com: {
      titulo: 'Loja 3 — Ed. Aurora', meta: 'Locação comercial · 60 meses',
      status: 'RASCUNHO', progresso: '40%',
      legenda: '40% preenchido · dados do imóvel pendentes',
      linhas: [['Locatária', 'Padaria Aurora ME'], ['Aluguel', 'R$ 6.900,00'], ['Vencimento', 'Todo dia 5'], ['Garantia', 'Caução · 3 meses']]
    }
  };

  function mostrarExemplo(tipo) {
    var e = EXEMPLOS[tipo];
    $('lp-mock-title').textContent = e.titulo;
    $('lp-mock-meta').textContent = e.meta;
    $('lp-mock-status').textContent = e.status;
    $('lp-mock-rows').innerHTML = e.linhas.map(function (l) {
      return '<div><dt>' + l[0] + '</dt><dd>' + l[1] + '</dd></div>';
    }).join('');
    $('lp-mock-bar').style.width = e.progresso;
    $('lp-mock-label').textContent = e.legenda;
    document.querySelectorAll('.lp-seg button').forEach(function (b) {
      var ativo = b.dataset.tipo === tipo;
      b.classList.toggle('active', ativo);
      b.setAttribute('aria-pressed', String(ativo));
    });
  }
  document.querySelectorAll('.lp-seg button').forEach(function (b) {
    b.addEventListener('click', function () { mostrarExemplo(b.dataset.tipo); });
  });
  mostrarExemplo('res');

  // ── Demo de máscaras (as mesmas regras do editor) ──
  function mascaraCpf(v) {
    var d = v.replace(/\D/g, '').slice(0, 11);
    if (d.length > 9) return d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-' + d.slice(9);
    if (d.length > 6) return d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6);
    if (d.length > 3) return d.slice(0, 3) + '.' + d.slice(3);
    return d;
  }
  function mascaraValor(v) {
    var d = v.replace(/\D/g, '').replace(/^0+/, '');
    if (!d) return '';
    while (d.length < 3) d = '0' + d;
    return 'R$ ' + d.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + d.slice(-2);
  }
  function mascaraDia(v) {
    var d = v.replace(/\D/g, '').slice(0, 2);
    return Number(d) > 31 ? '31' : d;
  }

  var campos = { nome: $('lp-nome'), cpf: $('lp-cpf'), valor: $('lp-valor'), dia: $('lp-dia') };
  var mascaras = { cpf: mascaraCpf, valor: mascaraValor, dia: mascaraDia };

  function atualizarDemo() {
    var nome = campos.nome.value.trim(), cpf = campos.cpf.value, valor = campos.valor.value, dia = campos.dia.value;
    var cpfOk = cpf.replace(/\D/g, '').length === 11;
    // textContent: o que a pessoa digita nunca vira HTML
    $('lp-c-nome').textContent = nome || '[NOME DO INQUILINO]';
    $('lp-c-cpf').textContent = cpf || '[CPF]';
    $('lp-c-valor').textContent = valor || '[VALOR]';
    $('lp-c-dia').textContent = dia || '[DIA]';
    var n = [nome, cpfOk, valor, dia].filter(Boolean).length;
    var st = $('lp-demo-status');
    st.textContent = n === 4 ? 'Tudo válido — pronto para gerar o PDF'
      : n === 0 ? 'Comece a digitar nos campos acima' : n + ' de 4 campos preenchidos';
    st.classList.toggle('ok', n === 4);
  }
  Object.keys(campos).forEach(function (k) {
    campos[k].addEventListener('input', function () {
      if (mascaras[k]) campos[k].value = mascaras[k](campos[k].value);
      atualizarDemo();
    });
  });

  // ── Como funciona ──
  var PREVIEWS = [
    { kicker: 'PASSO 1 · MODELOS', titulo: 'Modelos prontos para usar', linhas: [
      ['Locação Residencial', 'POPULAR', 'info'], ['Locação Comercial', 'MODELO', 'neutral'], ['Minuta Simplificada', 'MODELO', 'neutral']] },
    { kicker: 'PASSO 2 · EDITOR', titulo: 'Campos com máscara automática', linhas: [
      ['CPF · 123.456.789-00', 'VÁLIDO', 'ok'], ['Aluguel · R$ 2.450,00', 'VÁLIDO', 'ok'], ['Link enviado ao inquilino', 'PENDENTE', 'info']] },
    { kicker: 'PASSO 3 · EXPORTAÇÃO', titulo: 'PDF pronto para assinar', linhas: [
      ['Contrato_Apto302_Aurora.pdf', 'GERADO', 'ok'], ['Assinatura do locador', 'ASSINADO', 'ok'], ['Assinatura do inquilino', 'AGUARDANDO', 'info']] }
  ];
  var passos = document.querySelectorAll('.lp-step');
  var atual = 0;
  var pausado = parado; // menos movimento = não avança sozinho
  var timer = null;

  function mostrarPasso(i) {
    atual = i;
    passos.forEach(function (b, j) {
      b.classList.toggle('active', j === i);
      b.classList.toggle('feito', j < i);
      b.classList.toggle('rodando', j === i && !pausado);
      b.setAttribute('aria-pressed', String(j === i));
      // reinicia a barra do passo ativo
      var barra = b.querySelector('.lp-step-bar');
      barra.style.animation = 'none'; barra.offsetHeight; barra.style.animation = '';
    });
    var p = PREVIEWS[i];
    $('lp-preview').innerHTML =
      '<div class="lp-preview-kicker">' + p.kicker + '</div>' +
      '<div class="lp-preview-title">' + p.titulo + '</div>' +
      '<div class="lp-preview-lines">' + p.linhas.map(function (l) {
        return '<span class="lp-preview-line">' + l[0] + '<span class="lp-tag lp-tag-' + l[2] + '">' + l[1] + '</span></span>';
      }).join('') + '</div>';
  }

  function agendar() {
    clearInterval(timer);
    if (!pausado) timer = setInterval(function () { mostrarPasso((atual + 1) % passos.length); }, 4500);
  }

  // Clicar escolhe o passo e para ali; clicar de novo no mesmo retoma.
  passos.forEach(function (b, i) {
    b.addEventListener('click', function () {
      pausado = parado || !(pausado && atual === i);
      mostrarPasso(i);
      agendar();
    });
  });

  mostrarPasso(0);
  agendar();
})();
