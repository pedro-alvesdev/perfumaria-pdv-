-- =============================================================================
-- Perfumaria PDV — 01: Schema e Tabelas (espelho do banco no Supabase)
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS perfumaria;

CREATE TABLE IF NOT EXISTS perfumaria.produtos (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    codigo_barras TEXT UNIQUE,
    nome TEXT NOT NULL,
    marca TEXT,
    volume_ml INTEGER,
    preco_custo NUMERIC(10, 2) NOT NULL DEFAULT 0,
    preco_venda NUMERIC(10, 2) NOT NULL DEFAULT 0,
    estoque_atual INTEGER NOT NULL DEFAULT 0,
    estoque_minimo INTEGER NOT NULL DEFAULT 1,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS perfumaria.movimentacoes_estoque (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    produto_id UUID NOT NULL REFERENCES perfumaria.produtos(id) ON DELETE CASCADE,
    tipo TEXT NOT NULL CHECK (tipo IN ('entrada', 'saida_venda', 'ajuste', 'perda')),
    quantidade INTEGER NOT NULL,
    custo_unitario NUMERIC(10, 2),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS perfumaria.clientes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    nome TEXT NOT NULL,
    whatsapp TEXT NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS perfumaria.vendas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    cliente_id UUID REFERENCES perfumaria.clientes(id),
    tipo_venda TEXT NOT NULL CHECK (tipo_venda IN ('a_vista', 'crediario')),
    forma_pagamento_inicial TEXT CHECK (forma_pagamento_inicial IN ('pix', 'dinheiro', 'cartao')),
    valor_total NUMERIC(10, 2) NOT NULL,
    status TEXT NOT NULL DEFAULT 'em_aberto' CHECK (status IN ('quitada', 'em_aberto')),
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS perfumaria.itens_venda (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    venda_id UUID NOT NULL REFERENCES perfumaria.vendas(id) ON DELETE CASCADE,
    produto_id UUID NOT NULL REFERENCES perfumaria.produtos(id),
    quantidade INTEGER NOT NULL,
    preco_unitario NUMERIC(10, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS perfumaria.pagamentos_venda (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    venda_id UUID NOT NULL REFERENCES perfumaria.vendas(id) ON DELETE CASCADE,
    valor_pago NUMERIC(10, 2) NOT NULL CHECK (valor_pago > 0),
    forma_pagamento TEXT NOT NULL CHECK (forma_pagamento IN ('pix', 'dinheiro', 'cartao')),
    pago_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
