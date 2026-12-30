import { isSupabaseConfigured } from './config.js';
import {
  getCurrentSession,
  signInWithPasswordOnly,
  signInWithBiometric,
  registerBiometric,
  isBiometricSupported,
  hasBiometricEnabled,
  formatAuthError,
  signOut,
  onAuthChange
} from './auth.js';
import { lookupEanOnline, normalizeEan } from './ean.js';
import { BarcodeScanner } from './scanner.js';
import {
  listProdutos,
  findProdutoByCodigo,
  registrarEntradaExistente,
  cadastrarProdutoComEntrada,
  updateProduto,
  listClientes,
  findOrCreateCliente,
  registrarVenda,
  listFiadoVendas,
  listPagamentosVenda,
  registrarPagamentoFiado
} from './db.js';

// =============================================================================
// Estado Global
// =============================================================================
const state = {
  produtos: [],
  clientes: [],
  fiadoVendas: [],
  cart: [], // { produto_id, nome, preco_venda, estoque_atual, quantidade }
  saleType: 'a_vista', // 'a_vista' | 'crediario'
  paymentMethod: 'pix', // 'pix' | 'dinheiro' | 'cartao'
  lowStockOnly: false,
  showQuitadas: false,
  scannerTarget: null // 'caixa' | 'entrada'
};

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatMoney = (val) => brl.format(Number(val || 0));

const TAB_TITLES = {
  caixa: 'Caixa',
  entrada: 'Entrada de Estoque',
  estoque: 'Estoque',
  fiado: 'Fiado'
};

const FORMA_LABELS = {
  pix: 'Pix',
  dinheiro: 'Dinheiro',
  cartao: 'Cartão'
};

// =============================================================================
// Helpers de UI & Segurança DOM (zero innerHTML com dados dinâmicos)
// =============================================================================
function $(id) {
  return document.getElementById(id);
}

function clearElement(el) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function showToast(message, type = 'default') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type !== 'default' ? `toast-${type}` : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function formatDateBr(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit'
  });
}

function cleanPhoneForWhatsApp(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length >= 12) {
    digits = digits.slice(2);
  }
  return digits;
}

function buildWhatsAppUrl(phoneDigits, message) {
  const clean = cleanPhoneForWhatsApp(phoneDigits);
  if (clean.length < 10) return null;
  return `https://wa.me/55${clean}?text=${encodeURIComponent(message)}`;
}

// =============================================================================
// Navegação (4 abas fixas no rodapé)
// =============================================================================
function switchTab(tabName) {
  document.querySelectorAll('.tab-view').forEach((view) => {
    view.classList.toggle('active', view.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  $('header-title').textContent = TAB_TITLES[tabName] || 'Iraneide Alves';

  if (tabName === 'estoque') renderEstoque();
  if (tabName === 'fiado') loadAndRenderFiado();
}

// =============================================================================
// Carregamento de Dados
// =============================================================================
async function refreshProdutos() {
  state.produtos = await listProdutos();
  renderEstoque();
}

async function refreshClientes() {
  state.clientes = await listClientes();
  const select = $('caixa-existing-client');
  clearElement(select);

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '-- Novo cliente ou da agenda --';
  select.appendChild(defaultOpt);

  state.clientes.forEach((cli) => {
    const opt = document.createElement('option');
    opt.value = cli.id;
    opt.textContent = `${cli.nome} (${cli.whatsapp})`;
    select.appendChild(opt);
  });
}

async function loadAndRenderFiado() {
  try {
    state.fiadoVendas = await listFiadoVendas(state.showQuitadas);
    renderFiado();
  } catch (err) {
    showToast(err.message || 'Erro ao carregar fiado.', 'error');
  }
}

async function bootstrapAppData() {
  try {
    await Promise.all([refreshProdutos(), refreshClientes(), loadAndRenderFiado()]);
  } catch (err) {
    showToast(err.message || 'Erro ao carregar dados iniciais.', 'error');
  }
}

// =============================================================================
// ABA 2: ENTRADA DE MERCADORIA
// =============================================================================
function resetEntradaForms(keepCode = false) {
  if (!keepCode) {
    $('entrada-codigo').value = '';
    $('entrada-ean-status').textContent = '';
  }
  $('entrada-existente-form').classList.add('hidden');
  $('entrada-novo-form').classList.remove('hidden');
  $('entrada-existente-id').value = '';
  $('entrada-novo-form').reset();
  $('entrada-qtd').value = '1';
  ['entrada-nome', 'entrada-marca', 'entrada-volume'].forEach((id) => {
    $(id).classList.remove('highlight-review');
  });
}

async function handleEntradaLookup(rawCodigo) {
  const codigo = normalizeEan(rawCodigo) || String(rawCodigo || '').trim();
  $('entrada-codigo').value = codigo;
  const statusEl = $('entrada-ean-status');

  if (!codigo) {
    resetEntradaForms(false);
    return;
  }

  statusEl.textContent = 'Buscando código no estoque...';

  try {
    const existing = await findProdutoByCodigo(codigo);
    if (existing) {
      $('entrada-novo-form').classList.add('hidden');
      $('entrada-existente-form').classList.remove('hidden');
      $('entrada-existente-id').value = existing.id;
      $('entrada-existente-nome').textContent = existing.nome;
      $('entrada-existente-info').textContent = `${existing.marca || 'Sem marca'}${existing.volume_ml ? ` · ${existing.volume_ml}ml` : ''} · Estoque atual: ${existing.estoque_atual}`;
      $('entrada-existente-qtd').value = '1';
      $('entrada-existente-custo').value = Number(existing.preco_custo || 0).toFixed(2);
      statusEl.textContent = 'Produto encontrado! Informe apenas quantidade e custo.';
      $('entrada-existente-qtd').focus();
      return;
    }

    // Produto novo: abre cadastro rápido e consulta EAN assíncrona (timeout ~3s)
    $('entrada-existente-form').classList.add('hidden');
    $('entrada-novo-form').classList.remove('hidden');
    ['entrada-nome', 'entrada-marca', 'entrada-volume'].forEach((id) => {
      $(id).classList.remove('highlight-review');
    });

    statusEl.textContent = 'Código novo. Consultando base online (até 3s)...';
    const online = await lookupEanOnline(codigo);

    if (online.found) {
      if (online.nome) {
        $('entrada-nome').value = online.nome;
        $('entrada-nome').classList.add('highlight-review');
      }
      if (online.marca) {
        $('entrada-marca').value = online.marca;
        $('entrada-marca').classList.add('highlight-review');
      }
      if (online.volume_ml) {
        $('entrada-volume').value = String(online.volume_ml);
        $('entrada-volume').classList.add('highlight-review');
      }
      statusEl.textContent = 'Sugestão preenchida! Revise os campos destacados e informe os preços.';
      $('entrada-venda').focus();
    } else {
      statusEl.textContent = 'Código novo — preencha o nome do perfume.';
      $('entrada-nome').focus();
    }
  } catch (_err) {
    $('entrada-existente-form').classList.add('hidden');
    $('entrada-novo-form').classList.remove('hidden');
    statusEl.textContent = 'Preencha os dados manualmente.';
    $('entrada-nome').focus();
  }
}

async function handleSaveEntradaExistente(event) {
  event.preventDefault();
  const btn = $('btn-save-entrada-existente');
  btn.disabled = true;

  try {
    await registrarEntradaExistente({
      produtoId: $('entrada-existente-id').value,
      quantidade: $('entrada-existente-qtd').value,
      custoUnitario: $('entrada-existente-custo').value
    });
    resetEntradaForms(false);
    await refreshProdutos();
    showToast('Entrada registrada no estoque!', 'success');
  } catch (err) {
    showToast(err.message || 'Erro ao registrar entrada.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleSaveEntradaNovo(event) {
  event.preventDefault();
  const btn = $('btn-save-entrada-novo');
  btn.disabled = true;

  try {
    await cadastrarProdutoComEntrada({
      codigoBarras: $('entrada-codigo').value,
      nome: $('entrada-nome').value,
      marca: $('entrada-marca').value,
      volumeMl: $('entrada-volume').value,
      precoCusto: $('entrada-custo').value,
      precoVenda: $('entrada-venda').value,
      quantidade: $('entrada-qtd').value
    });
    resetEntradaForms(false);
    await refreshProdutos();
    showToast('Perfume cadastrado e entrada lançada!', 'success');
  } catch (err) {
    showToast(err.message || 'Erro ao cadastrar perfume.', 'error');
  } finally {
    btn.disabled = false;
  }
}

// =============================================================================
// ABA 3: ESTOQUE
// =============================================================================
function renderEstoque() {
  const listEl = $('estoque-list');
  const statsEl = $('estoque-stats');
  clearElement(listEl);

  const term = ($('estoque-search').value || '').trim().toLowerCase();
  const filtered = state.produtos.filter((p) => {
    const isLow = Number(p.estoque_atual) <= Number(p.estoque_minimo ?? 1);
    if (state.lowStockOnly && !isLow) return false;
    if (!term) return true;
    return (
      (p.nome || '').toLowerCase().includes(term) ||
      (p.marca || '').toLowerCase().includes(term) ||
      (p.codigo_barras || '').toLowerCase().includes(term)
    );
  });

  const lowCount = state.produtos.filter(
    (p) => Number(p.estoque_atual) <= Number(p.estoque_minimo ?? 1)
  ).length;
  statsEl.textContent = `${state.produtos.length} perfumes · ${lowCount} com estoque baixo`;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'card empty-state';
    const p = document.createElement('p');
    p.textContent = 'Nenhum perfume encontrado.';
    empty.appendChild(p);
    listEl.appendChild(empty);
    return;
  }

  filtered.forEach((prod) => {
    const isLow = Number(prod.estoque_atual) <= Number(prod.estoque_minimo ?? 1);
    const card = document.createElement('article');
    card.className = `item-card ${isLow ? 'low-stock' : ''}`;

    const top = document.createElement('div');
    top.className = 'item-card-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'item-card-title';
    title.textContent = prod.nome;

    const meta = document.createElement('div');
    meta.className = 'item-card-meta';
    const volText = prod.volume_ml ? ` · ${prod.volume_ml}ml` : '';
    const codeText = prod.codigo_barras ? ` · Cód: ${prod.codigo_barras}` : '';
    meta.textContent = `${prod.marca || 'Sem marca'}${volText} · ${formatMoney(prod.preco_venda)}${codeText}`;

    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);

    const badge = document.createElement('span');
    badge.className = `badge ${isLow ? 'badge-low' : 'badge-ok'}`;
    badge.textContent = `${prod.estoque_atual} un`;

    top.appendChild(titleWrap);
    top.appendChild(badge);

    const actions = document.createElement('div');
    actions.className = 'item-card-actions';

    const btnSell = document.createElement('button');
    btnSell.type = 'button';
    btnSell.className = 'btn btn-secondary btn-sm';
    btnSell.textContent = '+ Caixa';
    btnSell.addEventListener('click', () => {
      addToCart(prod);
      switchTab('caixa');
    });

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'btn btn-ghost btn-sm';
    btnEdit.textContent = 'Editar';
    btnEdit.addEventListener('click', () => openProdutoModal(prod));

    actions.appendChild(btnSell);
    actions.appendChild(btnEdit);

    card.appendChild(top);
    card.appendChild(actions);
    listEl.appendChild(card);
  });
}

function openProdutoModal(prod) {
  $('edit-produto-id').value = prod.id;
  $('edit-produto-nome').value = prod.nome;
  $('edit-produto-marca').value = prod.marca || '';
  $('edit-produto-volume').value = prod.volume_ml || '';
  $('edit-produto-venda').value = prod.preco_venda;
  $('edit-produto-estoque').value = prod.estoque_atual;
  $('edit-produto-min').value = prod.estoque_minimo ?? 1;
  $('produto-modal').classList.remove('hidden');
}

async function handleSaveProdutoEdit(event) {
  event.preventDefault();
  try {
    await updateProduto($('edit-produto-id').value, {
      nome: $('edit-produto-nome').value,
      marca: $('edit-produto-marca').value,
      volume_ml: $('edit-produto-volume').value,
      preco_venda: $('edit-produto-venda').value,
      estoque_atual: $('edit-produto-estoque').value,
      estoque_minimo: $('edit-produto-min').value
    });
    $('produto-modal').classList.add('hidden');
    await refreshProdutos();
    showToast('Perfume atualizado!', 'success');
  } catch (err) {
    showToast(err.message || 'Erro ao atualizar perfume.', 'error');
  }
}

// =============================================================================
// ABA 1: CAIXA (PDV + CLIENTES VIA AGENDA)
// =============================================================================
function renderSearchResults(query) {
  const container = $('caixa-search-results');
  clearElement(container);

  const term = query.trim().toLowerCase();
  if (!term) {
    container.classList.add('hidden');
    return;
  }

  const matches = state.produtos
    .filter((p) => {
      const nome = (p.nome || '').toLowerCase();
      const marca = (p.marca || '').toLowerCase();
      const code = (p.codigo_barras || '').toLowerCase();
      return nome.includes(term) || marca.includes(term) || code.includes(term);
    })
    .slice(0, 8);

  if (matches.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'helper-text';
    empty.textContent = 'Nenhum perfume encontrado.';
    container.appendChild(empty);
    container.classList.remove('hidden');
    return;
  }

  matches.forEach((prod) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-item';

    const info = document.createElement('div');
    info.className = 'search-item-info';

    const title = document.createElement('strong');
    title.textContent = prod.nome;

    const meta = document.createElement('small');
    meta.textContent = `${prod.marca ? `${prod.marca} · ` : ''}Estoque: ${prod.estoque_atual}`;

    info.appendChild(title);
    info.appendChild(meta);

    const price = document.createElement('span');
    price.className = 'search-item-price';
    price.textContent = formatMoney(prod.preco_venda);

    btn.appendChild(info);
    btn.appendChild(price);

    btn.addEventListener('click', () => {
      addToCart(prod);
      $('caixa-search').value = '';
      container.classList.add('hidden');
    });

    container.appendChild(btn);
  });

  container.classList.remove('hidden');
}

function addToCart(produto) {
  if (Number(produto.estoque_atual) <= 0) {
    showToast(`"${produto.nome}" está com estoque zerado!`, 'warning');
  }

  const existing = state.cart.find((item) => item.produto_id === produto.id);
  if (existing) {
    existing.quantidade += 1;
  } else {
    state.cart.push({
      produto_id: produto.id,
      nome: produto.nome,
      preco_venda: Number(produto.preco_venda),
      estoque_atual: Number(produto.estoque_atual),
      quantidade: 1
    });
  }

  $('receipt-card').classList.add('hidden');
  renderCart();
  showToast(`Adicionado: ${produto.nome}`, 'success');
}

function updateCartQty(produtoId, delta) {
  const idx = state.cart.findIndex((i) => i.produto_id === produtoId);
  if (idx === -1) return;
  state.cart[idx].quantidade += delta;
  if (state.cart[idx].quantidade <= 0) {
    state.cart.splice(idx, 1);
  }
  renderCart();
}

function renderCart() {
  const listEl = $('cart-list');
  clearElement(listEl);

  const hasItems = state.cart.length > 0;
  $('cart-empty').classList.toggle('hidden', hasItems);
  $('checkout-card').classList.toggle('hidden', !hasItems);
  $('btn-clear-cart').classList.toggle('hidden', !hasItems);

  if (!hasItems) return;

  let total = 0;
  state.cart.forEach((item) => {
    total += item.preco_venda * item.quantidade;

    const li = document.createElement('li');
    li.className = 'cart-item';

    const main = document.createElement('div');
    main.className = 'cart-item-main';

    const title = document.createElement('strong');
    title.textContent = item.nome;

    const sub = document.createElement('small');
    sub.textContent = `${formatMoney(item.preco_venda)} × ${item.quantidade} = ${formatMoney(item.preco_venda * item.quantidade)}`;

    main.appendChild(title);
    main.appendChild(sub);

    const controls = document.createElement('div');
    controls.className = 'qty-controls';

    const btnMinus = document.createElement('button');
    btnMinus.type = 'button';
    btnMinus.className = 'qty-btn';
    btnMinus.textContent = '−';
    btnMinus.addEventListener('click', () => updateCartQty(item.produto_id, -1));

    const qtySpan = document.createElement('span');
    qtySpan.className = 'qty-value';
    qtySpan.textContent = String(item.quantidade);

    const btnPlus = document.createElement('button');
    btnPlus.type = 'button';
    btnPlus.className = 'qty-btn';
    btnPlus.textContent = '+';
    btnPlus.addEventListener('click', () => updateCartQty(item.produto_id, 1));

    controls.appendChild(btnMinus);
    controls.appendChild(qtySpan);
    controls.appendChild(btnPlus);

    li.appendChild(main);
    li.appendChild(controls);
    listEl.appendChild(li);
  });

  $('cart-total').textContent = formatMoney(total);
}

async function handleContactPicker() {
  if (!('contacts' in navigator && 'ContactsManager' in window)) {
    showToast('Agenda disponível apenas no Android/Chrome. Digite Nome e WhatsApp.', 'warning');
    return;
  }

  try {
    const selected = await navigator.contacts.select(['name', 'tel'], { multiple: false });
    if (!selected || selected.length === 0) return;

    const contact = selected[0];
    const name = (contact.name && contact.name[0]) || '';
    const rawTel = (contact.tel && contact.tel[0]) || '';
    const cleanTel = cleanPhoneForWhatsApp(rawTel);

    if (name) $('caixa-client-name').value = name;
    if (cleanTel) $('caixa-client-whatsapp').value = cleanTel;
    $('caixa-existing-client').value = '';
    showToast('Contato importado da agenda!', 'success');
  } catch (_err) {
    showToast('Seleção cancelada. Preencha Nome e WhatsApp manualmente.', 'warning');
  }
}

async function handleFinalizeSale() {
  if (state.cart.length === 0) return;

  const btn = $('btn-finalize-sale');
  btn.disabled = true;

  try {
    const valorTotal = Number(
      state.cart.reduce((acc, i) => acc + i.preco_venda * i.quantidade, 0).toFixed(2)
    );
    const isCrediario = state.saleType === 'crediario';
    const entradaValor = isCrediario ? Math.max(0, Number($('fiado-entrada-valor').value || 0)) : 0;

    if (isCrediario && entradaValor > valorTotal) {
      throw new Error('A entrada não pode ser maior que o total da venda.');
    }

    const existingId = $('caixa-existing-client').value;
    const nomeInput = $('caixa-client-name').value.trim();
    const whatsInput = $('caixa-client-whatsapp').value.trim();

    let clienteObj = null;
    if (isCrediario) {
      if (existingId && !nomeInput) {
        clienteObj = state.clientes.find((c) => c.id === existingId) || null;
      } else {
        clienteObj = await findOrCreateCliente({ nome: nomeInput, whatsapp: whatsInput });
        await refreshClientes();
      }
      if (!clienteObj) {
        throw new Error('Selecione ou informe o cliente para venda no fiado.');
      }
    } else if (nomeInput && whatsInput) {
      clienteObj = await findOrCreateCliente({ nome: nomeInput, whatsapp: whatsInput });
      await refreshClientes();
    } else if (existingId) {
      clienteObj = state.clientes.find((c) => c.id === existingId) || null;
    }

    const itensSnapshot = state.cart.map((i) => ({ ...i }));

    await registrarVenda({
      clienteId: clienteObj ? clienteObj.id : null,
      tipoVenda: state.saleType,
      formaPagamento: state.paymentMethod,
      valorTotal,
      itens: itensSnapshot,
      entradaValor
    });

    // Monta recibo para WhatsApp
    const valorPagoAgora = isCrediario ? entradaValor : valorTotal;
    const saldoRestante = Math.max(0, valorTotal - valorPagoAgora);

    const itensTxt = itensSnapshot
      .map((i) => `• ${i.quantidade}x ${i.nome} (${formatMoney(i.preco_venda * i.quantidade)})`)
      .join('\n');

    const reciboMsg = [
      `Olá${clienteObj ? ` ${clienteObj.nome}` : ''}! Obrigada pela preferência ✿`,
      '',
      itensTxt,
      '',
      `Total: ${formatMoney(valorTotal)}`,
      `Pago agora: ${formatMoney(valorPagoAgora)} (${FORMA_LABELS[state.paymentMethod] || 'Pix'})`,
      isCrediario ? `Saldo restante: ${formatMoney(saldoRestante)}` : 'Status: Quitada'
    ].join('\n');

    $('receipt-summary').textContent = `Total: ${formatMoney(valorTotal)} · Pago: ${formatMoney(valorPagoAgora)}${isCrediario ? ` · Resta: ${formatMoney(saldoRestante)}` : ''}`;
    const waUrl = clienteObj ? buildWhatsAppUrl(clienteObj.whatsapp, reciboMsg) : null;
    const waBtn = $('btn-receipt-whatsapp');
    if (waUrl) {
      waBtn.href = waUrl;
      waBtn.classList.remove('hidden');
    } else {
      waBtn.classList.add('hidden');
    }
    $('receipt-card').classList.remove('hidden');

    // Limpa carrinho e campos
    state.cart = [];
    $('caixa-existing-client').value = '';
    $('caixa-client-name').value = '';
    $('caixa-client-whatsapp').value = '';
    $('fiado-entrada-valor').value = '';
    renderCart();

    await Promise.all([refreshProdutos(), loadAndRenderFiado()]);
    showToast('Venda finalizada com sucesso!', 'success');
  } catch (err) {
    showToast(err.message || 'Erro ao finalizar venda.', 'error');
  } finally {
    btn.disabled = false;
  }
}

// =============================================================================
// ABA 4: FIADO (CREDIÁRIO FLEXÍVEL)
// =============================================================================
function renderFiado() {
  const listEl = $('fiado-list');
  clearElement(listEl);

  const totalAberto = state.fiadoVendas.reduce((acc, v) => acc + Number(v.saldo_devedor || 0), 0);
  $('fiado-total-aberto').textContent = formatMoney(totalAberto);

  if (state.fiadoVendas.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'card empty-state';
    const p = document.createElement('p');
    p.textContent = state.showQuitadas ? 'Nenhuma venda no crediário.' : 'Nenhuma conta em aberto!';
    empty.appendChild(p);
    listEl.appendChild(empty);
    return;
  }

  state.fiadoVendas.forEach((venda) => {
    const saldo = Number(venda.saldo_devedor || 0);
    const quitada = venda.status === 'quitada' || saldo <= 0;

    const card = document.createElement('article');
    card.className = 'item-card';

    const top = document.createElement('div');
    top.className = 'item-card-top';

    const info = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'item-card-title';
    title.textContent = venda.cliente_nome || 'Cliente';

    const meta = document.createElement('div');
    meta.className = 'item-card-meta';
    meta.textContent = `${formatDateBr(venda.criado_em)} · Total: ${formatMoney(venda.valor_total)} · Pago: ${formatMoney(venda.total_pago)}`;

    info.appendChild(title);
    info.appendChild(meta);

    const badge = document.createElement('span');
    badge.className = `badge ${quitada ? 'badge-ok' : 'badge-warn'}`;
    badge.textContent = quitada ? 'Quitada' : `Falta ${formatMoney(saldo)}`;

    top.appendChild(info);
    top.appendChild(badge);
    card.appendChild(top);

    const actions = document.createElement('div');
    actions.className = 'item-card-actions';

    if (!quitada) {
      const btnPay = document.createElement('button');
      btnPay.type = 'button';
      btnPay.className = 'btn btn-primary btn-sm';
      btnPay.textContent = 'Registrar Pagamento';
      btnPay.addEventListener('click', () => openPagamentoModal(venda));
      actions.appendChild(btnPay);

      const waUrl = buildWhatsAppUrl(
        venda.cliente_whatsapp,
        `Olá ${venda.cliente_nome || ''}! Tudo bem? Passando para lembrar do seu saldo em aberto na perfumaria: ${formatMoney(saldo)}. Qualquer dúvida estou à disposição!`
      );
      if (waUrl) {
        const waLink = document.createElement('a');
        waLink.href = waUrl;
        waLink.target = '_blank';
        waLink.rel = 'noopener noreferrer';
        waLink.className = 'btn btn-secondary btn-sm';
        waLink.textContent = 'Cobrar no WhatsApp';
        actions.appendChild(waLink);
      }
    }

    card.appendChild(actions);
    listEl.appendChild(card);
  });
}

async function openPagamentoModal(venda) {
  $('pagamento-venda-id').value = venda.id;
  $('pagamento-cliente-info').textContent = `${venda.cliente_nome || 'Cliente'} · Saldo devedor: ${formatMoney(venda.saldo_devedor)}`;
  $('pagamento-valor').value = Number(venda.saldo_devedor).toFixed(2);
  $('pagamento-modal').classList.remove('hidden');

  const histEl = $('pagamento-history-list');
  clearElement(histEl);
  const loadingLi = document.createElement('li');
  loadingLi.textContent = 'Carregando histórico...';
  histEl.appendChild(loadingLi);

  try {
    const pagamentos = await listPagamentosVenda(venda.id);
    clearElement(histEl);
    if (pagamentos.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.textContent = 'Nenhum pagamento registrado ainda.';
      histEl.appendChild(emptyLi);
      return;
    }
    pagamentos.forEach((p) => {
      const li = document.createElement('li');
      li.textContent = `${formatDateBr(p.pago_em)} · ${formatMoney(p.valor_pago)} (${FORMA_LABELS[p.forma_pagamento] || p.forma_pagamento})`;
      histEl.appendChild(li);
    });
  } catch (_err) {
    clearElement(histEl);
  }
}

async function handleSavePagamento(event) {
  event.preventDefault();
  try {
    await registrarPagamentoFiado({
      vendaId: $('pagamento-venda-id').value,
      valorPago: $('pagamento-valor').value,
      formaPagamento: $('pagamento-forma').value
    });
    $('pagamento-modal').classList.add('hidden');
    await loadAndRenderFiado();
    showToast('Pagamento registrado!', 'success');
  } catch (err) {
    showToast(err.message || 'Erro ao registrar pagamento.', 'error');
  }
}

// =============================================================================
// SCANNER DE CÓDIGO DE BARRAS
// =============================================================================
let scannerInstance = null;

function openScanner(target) {
  state.scannerTarget = target;
  $('scanner-manual-ean').value = '';
  $('scanner-status').textContent = '';
  $('scanner-permission-box').classList.remove('hidden');
  $('scanner-reader').classList.add('hidden');
  $('scanner-modal').classList.remove('hidden');
}

async function closeScanner() {
  if (scannerInstance) {
    await scannerInstance.stop();
  }
  $('scanner-modal').classList.add('hidden');
}

async function onBarcodeResolved(rawCode) {
  const code = normalizeEan(rawCode) || String(rawCode || '').trim();
  if (!code) return;
  await closeScanner();

  if (state.scannerTarget === 'entrada') {
    await handleEntradaLookup(code);
    return;
  }

  if (state.scannerTarget === 'caixa') {
    const prod = state.produtos.find(
      (p) => (normalizeEan(p.codigo_barras) || p.codigo_barras) === code
    );
    if (prod) {
      addToCart(prod);
    } else {
      showToast(`Código ${code} não encontrado no estoque.`, 'warning');
    }
  }
}

// =============================================================================
// AUTH & BOOTSTRAP
// =============================================================================
let currentSession = null;

function showAuthScreen() {
  $('auth-screen').classList.remove('hidden');
  $('app-shell').classList.add('hidden');
  $('config-warning').classList.toggle('hidden', isSupabaseConfigured());
  $('btn-biometric-login').classList.toggle('hidden', !hasBiometricEnabled());
}

async function showAppShell(session) {
  currentSession = session;
  $('auth-screen').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
  $('user-email-badge').textContent = session?.user?.email || '';

  const canBio = await isBiometricSupported();
  $('biometric-setup-banner').classList.toggle('hidden', !canBio || hasBiometricEnabled());
}

async function tryAutoRegisterBiometric(session) {
  try {
    const canBio = await isBiometricSupported();
    if (!canBio || hasBiometricEnabled()) return;
    const ok = await registerBiometric(session);
    if (ok) {
      $('biometric-setup-banner').classList.add('hidden');
      showToast('Digital salva! Nos próximos acessos entre direto com a digital.', 'success');
    }
  } catch (_err) {
    // Se o navegador exigir toque direto após o fetch, o banner ficará visível
  }
}

function bindEvents() {
  // Login com senha
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    const btn = $('login-submit');
    errEl.classList.add('hidden');
    btn.disabled = true;

    try {
      const session = await signInWithPasswordOnly(
        $('login-password').value,
        $('login-keep-connected').checked
      );
      $('login-password').value = '';
      await showAppShell(session);
      await Promise.all([bootstrapAppData(), tryAutoRegisterBiometric(session)]);
    } catch (err) {
      errEl.textContent = formatAuthError(err);
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });

  // Login com digital
  $('btn-biometric-login').addEventListener('click', async () => {
    const errEl = $('login-error');
    const btn = $('btn-biometric-login');
    errEl.classList.add('hidden');
    btn.disabled = true;

    try {
      const session = await signInWithBiometric();
      await showAppShell(session);
      await bootstrapAppData();
    } catch (err) {
      const msg =
        err && err.name === 'NotAllowedError'
          ? 'Leitura da digital cancelada. Tente novamente ou use a senha.'
          : formatAuthError(err);
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
      $('btn-biometric-login').classList.toggle('hidden', !hasBiometricEnabled());
    } finally {
      btn.disabled = false;
    }
  });

  // Ativar digital manualmente pelo banner (quando navegador pedir toque direto)
  $('btn-activate-biometric').addEventListener('click', async () => {
    try {
      const session = currentSession || (await getCurrentSession());
      if (!session) throw new Error('Sessão não encontrada.');
      const ok = await registerBiometric(session);
      if (ok) {
        $('biometric-setup-banner').classList.add('hidden');
        showToast('Digital ativada para os próximos acessos!', 'success');
      }
    } catch (err) {
      showToast(err.message || 'Não foi possível ativar a digital.', 'error');
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await signOut();
    showAuthScreen();
  });

  // Rodapé
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Caixa
  $('caixa-search').addEventListener('input', (e) => renderSearchResults(e.target.value));
  $('caixa-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const code = normalizeEan(e.target.value);
      if (code.length >= 8) {
        const match = state.produtos.find((p) => normalizeEan(p.codigo_barras) === code);
        if (match) {
          addToCart(match);
          e.target.value = '';
          $('caixa-search-results').classList.add('hidden');
        }
      }
    }
  });

  $('btn-clear-cart').addEventListener('click', () => {
    state.cart = [];
    renderCart();
  });

  $('btn-close-receipt').addEventListener('click', () => {
    $('receipt-card').classList.add('hidden');
  });

  document.querySelectorAll('[data-sale-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-sale-type]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.saleType = btn.dataset.saleType;
      const isCred = state.saleType === 'crediario';
      $('fiado-entrada-wrap').classList.toggle('hidden', !isCred);
      $('client-box-title').textContent = isCred
        ? 'Cliente do Fiado *'
        : 'Cliente (opcional para recibo)';
      $('payment-method-label').textContent = isCred
        ? 'Forma da entrada (se houver)'
        : 'Forma de pagamento';
    });
  });

  document.querySelectorAll('[data-pay]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-pay]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.paymentMethod = chip.dataset.pay;
    });
  });

  $('caixa-existing-client').addEventListener('change', (e) => {
    const cli = state.clientes.find((c) => c.id === e.target.value);
    if (cli) {
      $('caixa-client-name').value = cli.nome;
      $('caixa-client-whatsapp').value = cli.whatsapp;
    }
  });

  $('btn-contact-picker').addEventListener('click', handleContactPicker);
  $('btn-finalize-sale').addEventListener('click', handleFinalizeSale);

  // Entrada
  $('btn-entrada-buscar').addEventListener('click', () => {
    handleEntradaLookup($('entrada-codigo').value);
  });
  $('entrada-codigo').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleEntradaLookup(e.target.value);
    }
  });
  $('btn-entrada-trocar').addEventListener('click', () => resetEntradaForms(false));
  $('entrada-existente-form').addEventListener('submit', handleSaveEntradaExistente);
  $('entrada-novo-form').addEventListener('submit', handleSaveEntradaNovo);

  // Estoque
  $('estoque-search').addEventListener('input', renderEstoque);
  $('btn-estoque-low').addEventListener('click', () => {
    state.lowStockOnly = !state.lowStockOnly;
    $('btn-estoque-low').setAttribute('aria-pressed', String(state.lowStockOnly));
    renderEstoque();
  });
  $('btn-close-produto').addEventListener('click', () => $('produto-modal').classList.add('hidden'));
  $('produto-edit-form').addEventListener('submit', handleSaveProdutoEdit);

  // Fiado
  $('btn-toggle-quitadas').addEventListener('click', () => {
    state.showQuitadas = !state.showQuitadas;
    $('btn-toggle-quitadas').setAttribute('aria-pressed', String(state.showQuitadas));
    loadAndRenderFiado();
  });
  $('btn-close-pagamento').addEventListener('click', () => $('pagamento-modal').classList.add('hidden'));
  $('pagamento-form').addEventListener('submit', handleSavePagamento);

  // Scanner
  scannerInstance = new BarcodeScanner({
    containerId: 'scanner-reader',
    onDetected: onBarcodeResolved,
    onStatus: (msg) => {
      $('scanner-status').textContent = msg;
    }
  });

  $('btn-caixa-scan').addEventListener('click', () => openScanner('caixa'));
  $('btn-entrada-scan').addEventListener('click', () => openScanner('entrada'));
  $('btn-close-scanner').addEventListener('click', closeScanner);
  $('btn-start-camera').addEventListener('click', async () => {
    $('scanner-permission-box').classList.add('hidden');
    $('scanner-reader').classList.remove('hidden');
    const started = await scannerInstance.start();
    if (!started) {
      $('scanner-reader').classList.add('hidden');
      $('scanner-permission-box').classList.remove('hidden');
    }
  });
  $('btn-scanner-manual-ok').addEventListener('click', () => {
    onBarcodeResolved($('scanner-manual-ean').value);
  });
}

async function init() {
  bindEvents();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  if (!isSupabaseConfigured()) {
    showAuthScreen();
    return;
  }

  try {
    const session = await getCurrentSession();
    if (session) {
      await showAppShell(session);
      await bootstrapAppData();
    } else {
      showAuthScreen();
    }

    onAuthChange((newSession) => {
      if (!newSession) {
        showAuthScreen();
      }
    });
  } catch (_err) {
    showAuthScreen();
  }
}

init();
