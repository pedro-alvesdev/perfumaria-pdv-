-- =============================================================================
-- Perfumaria PDV — 02: RLS, Índices, Funções e Triggers
-- =============================================================================

-- Permissões de acesso ao schema perfumaria para usuários autenticados
GRANT USAGE ON SCHEMA perfumaria TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA perfumaria TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA perfumaria TO authenticated;

-- =============================================================================
-- 1. Row Level Security (RLS): owner_id = auth.uid()
-- =============================================================================
ALTER TABLE perfumaria.produtos ENABLE ROW LEVEL SECURITY;
ALTER TABLE perfumaria.movimentacoes_estoque ENABLE ROW LEVEL SECURITY;
ALTER TABLE perfumaria.clientes ENABLE ROW LEVEL SECURITY;
ALTER TABLE perfumaria.vendas ENABLE ROW LEVEL SECURITY;
ALTER TABLE perfumaria.itens_venda ENABLE ROW LEVEL SECURITY;
ALTER TABLE perfumaria.pagamentos_venda ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "produtos_owner_all" ON perfumaria.produtos;
CREATE POLICY "produtos_owner_all"
    ON perfumaria.produtos
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "movimentacoes_owner_all" ON perfumaria.movimentacoes_estoque;
CREATE POLICY "movimentacoes_owner_all"
    ON perfumaria.movimentacoes_estoque
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "clientes_owner_all" ON perfumaria.clientes;
CREATE POLICY "clientes_owner_all"
    ON perfumaria.clientes
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "vendas_owner_all" ON perfumaria.vendas;
CREATE POLICY "vendas_owner_all"
    ON perfumaria.vendas
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "itens_venda_owner_all" ON perfumaria.itens_venda;
CREATE POLICY "itens_venda_owner_all"
    ON perfumaria.itens_venda
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "pagamentos_venda_owner_all" ON perfumaria.pagamentos_venda;
CREATE POLICY "pagamentos_venda_owner_all"
    ON perfumaria.pagamentos_venda
    FOR ALL
    TO authenticated
    USING (owner_id = auth.uid())
    WITH CHECK (owner_id = auth.uid());

-- =============================================================================
-- 2. Índices de busca (codigo_barras, venda_id, cliente_id, status)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_produtos_codigo_barras
    ON perfumaria.produtos (owner_id, codigo_barras)
    WHERE codigo_barras IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_produtos_nome
    ON perfumaria.produtos (owner_id, nome);

CREATE INDEX IF NOT EXISTS idx_movimentacoes_produto_id
    ON perfumaria.movimentacoes_estoque (produto_id, criado_em DESC);

CREATE INDEX IF NOT EXISTS idx_vendas_cliente_id
    ON perfumaria.vendas (owner_id, cliente_id);

CREATE INDEX IF NOT EXISTS idx_vendas_status
    ON perfumaria.vendas (owner_id, status, criado_em DESC);

CREATE INDEX IF NOT EXISTS idx_itens_venda_venda_id
    ON perfumaria.itens_venda (venda_id);

CREATE INDEX IF NOT EXISTS idx_pagamentos_venda_venda_id
    ON perfumaria.pagamentos_venda (venda_id, pago_em DESC);

-- =============================================================================
-- 3. Funções e Triggers de Regras de Negócio
-- =============================================================================

-- 3a. Entrada de estoque: soma quantidade em produtos.estoque_atual
--     ao inserir tipo = 'entrada' em movimentacoes_estoque
CREATE OR REPLACE FUNCTION perfumaria.somar_estoque_entrada()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = perfumaria, public
AS $$
BEGIN
    IF NEW.tipo = 'entrada' AND NEW.quantidade > 0 THEN
        UPDATE perfumaria.produtos
        SET estoque_atual = estoque_atual + NEW.quantidade,
            preco_custo = COALESCE(NEW.custo_unitario, preco_custo)
        WHERE id = NEW.produto_id
          AND owner_id = NEW.owner_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_movimentacoes_entrada_estoque ON perfumaria.movimentacoes_estoque;
CREATE TRIGGER trg_movimentacoes_entrada_estoque
    AFTER INSERT ON perfumaria.movimentacoes_estoque
    FOR EACH ROW
    EXECUTE FUNCTION perfumaria.somar_estoque_entrada();

-- 3b. Baixa automática de estoque: subtrai quantidade em produtos.estoque_atual
--     e registra saida_venda em movimentacoes_estoque ao inserir em itens_venda
CREATE OR REPLACE FUNCTION perfumaria.baixar_estoque_item_venda()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = perfumaria, public
AS $$
BEGIN
    UPDATE perfumaria.produtos
    SET estoque_atual = GREATEST(estoque_atual - NEW.quantidade, 0)
    WHERE id = NEW.produto_id
      AND owner_id = NEW.owner_id;

    INSERT INTO perfumaria.movimentacoes_estoque (
        owner_id,
        produto_id,
        tipo,
        quantidade
    ) VALUES (
        NEW.owner_id,
        NEW.produto_id,
        'saida_venda',
        NEW.quantidade
    );

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_itens_venda_baixar_estoque ON perfumaria.itens_venda;
CREATE TRIGGER trg_itens_venda_baixar_estoque
    AFTER INSERT ON perfumaria.itens_venda
    FOR EACH ROW
    EXECUTE FUNCTION perfumaria.baixar_estoque_item_venda();

-- 3c. Quitação automática de venda: recalcula saldo (valor_total - soma(valor_pago))
--     e atualiza vendas.status = 'quitada' quando zerar
CREATE OR REPLACE FUNCTION perfumaria.atualizar_status_venda_pagamento()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = perfumaria, public
AS $$
DECLARE
    v_venda_id UUID;
    v_valor_total NUMERIC(10, 2);
    v_total_pago NUMERIC(10, 2);
BEGIN
    v_venda_id := COALESCE(NEW.venda_id, OLD.venda_id);

    SELECT valor_total
      INTO v_valor_total
      FROM perfumaria.vendas
     WHERE id = v_venda_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT COALESCE(SUM(valor_pago), 0)
      INTO v_total_pago
      FROM perfumaria.pagamentos_venda
     WHERE venda_id = v_venda_id;

    UPDATE perfumaria.vendas
       SET status = CASE
           WHEN (v_valor_total - v_total_pago) <= 0 THEN 'quitada'
           ELSE 'em_aberto'
       END
     WHERE id = v_venda_id;

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_pagamentos_venda_status ON perfumaria.pagamentos_venda;
CREATE TRIGGER trg_pagamentos_venda_status
    AFTER INSERT OR UPDATE OR DELETE ON perfumaria.pagamentos_venda
    FOR EACH ROW
    EXECUTE FUNCTION perfumaria.atualizar_status_venda_pagamento();

-- =============================================================================
-- 4. View de Crediário (Fiado) com saldo devedor calculado
-- =============================================================================
CREATE OR REPLACE VIEW perfumaria.vw_fiado_vendas
WITH (security_invoker = true) AS
SELECT
    v.id,
    v.owner_id,
    v.cliente_id,
    c.nome AS cliente_nome,
    c.whatsapp AS cliente_whatsapp,
    v.tipo_venda,
    v.status,
    v.valor_total,
    COALESCE(SUM(p.valor_pago), 0)::NUMERIC(10, 2) AS total_pago,
    GREATEST(v.valor_total - COALESCE(SUM(p.valor_pago), 0), 0)::NUMERIC(10, 2) AS saldo_devedor,
    v.criado_em
FROM perfumaria.vendas v
LEFT JOIN perfumaria.clientes c ON c.id = v.cliente_id
LEFT JOIN perfumaria.pagamentos_venda p ON p.venda_id = v.id
WHERE v.tipo_venda = 'crediario'
GROUP BY v.id, c.nome, c.whatsapp;

GRANT SELECT ON perfumaria.vw_fiado_vendas TO authenticated;
