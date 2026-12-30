import { getSupabase } from './auth.js';
import { normalizeEan } from './ean.js';

function requireClient() {
  const client = getSupabase();
  if (!client) {
    throw new Error('Supabase não configurado.');
  }
  return client;
}

async function requireOwnerId(client) {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  return data.user.id;
}

function formatDbError(error, fallbackMsg) {
  if (!error) return fallbackMsg;
  if (error.code === '23505') return 'Já existe um registro com este código de barras.';
  if (error.code === '42501') return 'Sem permissão para esta operação. Faça login novamente.';
  return error.message || fallbackMsg;
}

// =============================================================================
// PRODUTOS & MOVIMENTAÇÕES DE ESTOQUE
// =============================================================================

export async function listProdutos() {
  const client = requireClient();
  const { data, error } = await client
    .from('produtos')
    .select('*')
    .order('nome', { ascending: true });

  if (error) throw new Error(formatDbError(error, 'Erro ao listar produtos.'));
  return data || [];
}

export async function findProdutoByCodigo(rawCodigo) {
  const codigo = normalizeEan(rawCodigo) || String(rawCodigo || '').trim();
  if (!codigo) return null;

  const client = requireClient();
  const { data, error } = await client
    .from('produtos')
    .select('*')
    .eq('codigo_barras', codigo)
    .maybeSingle();

  if (error) throw new Error(formatDbError(error, 'Erro ao buscar produto por código.'));
  return data;
}

export async function registrarEntradaExistente({ produtoId, quantidade, custoUnitario }) {
  const client = requireClient();
  const ownerId = await requireOwnerId(client);
  const qtd = Number(quantidade);
  const custo = Number(custoUnitario || 0);

  if (!produtoId || qtd <= 0) {
    throw new Error('Informe uma quantidade válida.');
  }

  // Trigger trg_movimentacoes_entrada_estoque soma estoque_atual e atualiza preco_custo
  const { error } = await client.from('movimentacoes_estoque').insert({
    owner_id: ownerId,
    produto_id: produtoId,
    tipo: 'entrada',
    quantidade: qtd,
    custo_unitario: custo
  });

  if (error) throw new Error(formatDbError(error, 'Erro ao registrar entrada de estoque.'));
}

export async function cadastrarProdutoComEntrada({
  codigoBarras,
  nome,
  marca,
  volumeMl,
  precoCusto,
  precoVenda,
  quantidade
}) {
  const client = requireClient();
  const ownerId = await requireOwnerId(client);

  const cleanCode = normalizeEan(codigoBarras) || String(codigoBarras || '').trim() || null;
  const cleanName = String(nome || '').trim();
  const qtd = Number(quantidade);
  const custo = Number(precoCusto || 0);
  const venda = Number(precoVenda);

  if (!cleanName) throw new Error('Informe o nome do perfume.');
  if (qtd <= 0) throw new Error('Informe uma quantidade maior que zero.');

  // Cria com estoque_atual = 0 e deixa o trigger somar via movimentacoes_estoque
  const { data: created, error: insErr } = await client
    .from('produtos')
    .insert({
      owner_id: ownerId,
      codigo_barras: cleanCode,
      nome: cleanName,
      marca: marca?.trim() || null,
      volume_ml: volumeMl ? Number(volumeMl) : null,
      preco_custo: custo,
      preco_venda: venda,
      estoque_atual: 0
    })
    .select('*')
    .single();

  if (insErr) throw new Error(formatDbError(insErr, 'Erro ao cadastrar perfume.'));

  const { error: movErr } = await client.from('movimentacoes_estoque').insert({
    owner_id: ownerId,
    produto_id: created.id,
    tipo: 'entrada',
    quantidade: qtd,
    custo_unitario: custo
  });

  if (movErr) throw new Error(formatDbError(movErr, 'Produto criado, mas falhou ao lançar entrada.'));
  return created;
}

export async function updateProduto(id, { nome, marca, volume_ml, preco_venda, estoque_atual, estoque_minimo }) {
  const client = requireClient();
  const { error } = await client
    .from('produtos')
    .update({
      nome: String(nome || '').trim(),
      marca: marca?.trim() || null,
      volume_ml: volume_ml ? Number(volume_ml) : null,
      preco_venda: Number(preco_venda),
      estoque_atual: Number(estoque_atual),
      estoque_minimo: Number(estoque_minimo ?? 1)
    })
    .eq('id', id);

  if (error) throw new Error(formatDbError(error, 'Erro ao atualizar perfume.'));
}

// =============================================================================
// CLIENTES
// =============================================================================

export async function listClientes() {
  const client = requireClient();
  const { data, error } = await client
    .from('clientes')
    .select('*')
    .order('nome', { ascending: true });

  if (error) throw new Error(formatDbError(error, 'Erro ao listar clientes.'));
  return data || [];
}

export async function findOrCreateCliente({ nome, whatsapp }) {
  const client = requireClient();
  const ownerId = await requireOwnerId(client);
  const cleanName = String(nome || '').trim();
  const cleanPhone = String(whatsapp || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');

  if (!cleanName || cleanPhone.length < 10) {
    throw new Error('Informe nome e WhatsApp válido com DDD.');
  }

  const { data: existing, error: findErr } = await client
    .from('clientes')
    .select('*')
    .eq('whatsapp', cleanPhone)
    .maybeSingle();

  if (findErr) throw new Error(formatDbError(findErr, 'Erro ao verificar cliente.'));
  if (existing) {
    if (existing.nome !== cleanName) {
      await client.from('clientes').update({ nome: cleanName }).eq('id', existing.id);
      existing.nome = cleanName;
    }
    return existing;
  }

  const { data: created, error: insErr } = await client
    .from('clientes')
    .insert({
      owner_id: ownerId,
      nome: cleanName,
      whatsapp: cleanPhone
    })
    .select('*')
    .single();

  if (insErr) throw new Error(formatDbError(insErr, 'Erro ao salvar cliente.'));
  return created;
}

// =============================================================================
// VENDAS, ITENS E PAGAMENTOS (CREDIÁRIO / FIADO)
// =============================================================================

export async function registrarVenda({
  clienteId,
  tipoVenda,
  formaPagamento,
  valorTotal,
  itens,
  entradaValor = 0
}) {
  const client = requireClient();
  const ownerId = await requireOwnerId(client);

  const isAVista = tipoVenda === 'a_vista';
  const statusInicial = isAVista ? 'quitada' : 'em_aberto';
  const formaInicial = isAVista || Number(entradaValor) > 0 ? formaPagamento : null;

  const { data: venda, error: vendaErr } = await client
    .from('vendas')
    .insert({
      owner_id: ownerId,
      cliente_id: clienteId || null,
      tipo_venda: tipoVenda,
      forma_pagamento_inicial: formaInicial,
      valor_total: Number(valorTotal),
      status: statusInicial
    })
    .select('*')
    .single();

  if (vendaErr) throw new Error(formatDbError(vendaErr, 'Erro ao registrar venda.'));

  // Inserir itens dispara trg_itens_venda_baixar_estoque
  const itensPayload = itens.map((item) => ({
    owner_id: ownerId,
    venda_id: venda.id,
    produto_id: item.produto_id,
    quantidade: Number(item.quantidade),
    preco_unitario: Number(item.preco_venda)
  }));

  const { error: itensErr } = await client.from('itens_venda').insert(itensPayload);
  if (itensErr) throw new Error(formatDbError(itensErr, 'Erro ao gravar itens da venda.'));

  // Registra pagamento na tabela pagamentos_venda (à vista ou entrada do crediário)
  const valorPagamento = isAVista ? Number(valorTotal) : Number(entradaValor || 0);
  if (valorPagamento > 0) {
    const { error: pagErr } = await client.from('pagamentos_venda').insert({
      owner_id: ownerId,
      venda_id: venda.id,
      valor_pago: valorPagamento,
      forma_pagamento: formaPagamento
    });
    if (pagErr) throw new Error(formatDbError(pagErr, 'Erro ao registrar pagamento da venda.'));
  }

  return venda;
}

export async function listFiadoVendas(includeQuitadas = false) {
  const client = requireClient();
  let query = client
    .from('vw_fiado_vendas')
    .select('*')
    .order('criado_em', { ascending: false });

  if (!includeQuitadas) {
    query = query.eq('status', 'em_aberto');
  }

  const { data, error } = await query;
  if (error) throw new Error(formatDbError(error, 'Erro ao carregar crediário.'));
  return data || [];
}

export async function listPagamentosVenda(vendaId) {
  const client = requireClient();
  const { data, error } = await client
    .from('pagamentos_venda')
    .select('*')
    .eq('venda_id', vendaId)
    .order('pago_em', { ascending: false });

  if (error) throw new Error(formatDbError(error, 'Erro ao carregar histórico de pagamentos.'));
  return data || [];
}

export async function registrarPagamentoFiado({ vendaId, valorPago, formaPagamento }) {
  const client = requireClient();
  const ownerId = await requireOwnerId(client);

  // Trigger trg_pagamentos_venda_status atualiza vendas.status = 'quitada' se saldo zerar
  const { error } = await client.from('pagamentos_venda').insert({
    owner_id: ownerId,
    venda_id: vendaId,
    valor_pago: Number(valorPago),
    forma_pagamento: formaPagamento
  });

  if (error) throw new Error(formatDbError(error, 'Erro ao registrar pagamento.'));
}
