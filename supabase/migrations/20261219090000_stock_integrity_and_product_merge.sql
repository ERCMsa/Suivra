-- Stock integrity and duplicate-material management
--
-- 1. apply_stock_movement / apply_stock_delta make every stock change atomic
--    (movement row + product balance update in one transaction) and validate
--    that an outgoing movement never exceeds the available quantity.
-- 2. delete_product removes a material only when it is not referenced by any
--    exit document and surfaces a clear error otherwise.
-- 3. merge_products moves all history/references of a duplicate into the
--    retained material, sums the quantities and deletes the duplicate.

CREATE OR REPLACE FUNCTION public.apply_stock_movement(
  _product_id uuid,
  _type text,
  _quantity numeric,
  _length numeric DEFAULT NULL,
  _width numeric DEFAULT NULL,
  _notes text DEFAULT NULL,
  _taken_by text DEFAULT NULL
)
RETURNS public.products
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_product public.products;
  v_new_quantity numeric;
  v_length numeric;
  v_width numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.has_any_role(auth.uid(), ARRAY['admin', 'magasinier']::public.app_role[]) THEN
    RAISE EXCEPTION 'Insufficient permission to modify stock';
  END IF;

  IF _type IS NULL OR _type NOT IN ('in', 'out') THEN
    RAISE EXCEPTION 'Invalid movement type';
  END IF;

  IF _quantity IS NULL OR _quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive';
  END IF;

  SELECT * INTO v_product
  FROM public.products
  WHERE id = _product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;

  IF _type = 'out' AND _quantity > v_product.quantity THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK:%', v_product.designation;
  END IF;

  v_new_quantity := CASE
    WHEN _type = 'in' THEN v_product.quantity + _quantity
    ELSE v_product.quantity - _quantity
  END;

  v_length := COALESCE(_length, v_product.length, 0);
  v_width := COALESCE(_width, v_product.width, 0);

  INSERT INTO public.stock_movements (
    product_id, type, quantity, length, width, surface, notes, created_by, taken_by
  ) VALUES (
    _product_id, _type, _quantity, v_length, v_width,
    round(_quantity * v_length * v_width, 2), _notes, auth.uid(), _taken_by
  );

  UPDATE public.products
  SET
    quantity = v_new_quantity,
    surface = round(v_new_quantity * COALESCE(length, 0) * COALESCE(width, 0), 2)
  WHERE id = _product_id
  RETURNING * INTO v_product;

  RETURN v_product;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_stock_delta(
  _product_id uuid,
  _delta numeric,
  _notes text DEFAULT NULL,
  _taken_by text DEFAULT NULL
)
RETURNS public.products
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_product public.products;
  v_quantity numeric;
  v_new_quantity numeric;
  v_type text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.has_any_role(auth.uid(), ARRAY['admin', 'magasinier']::public.app_role[]) THEN
    RAISE EXCEPTION 'Insufficient permission to modify stock';
  END IF;

  SELECT * INTO v_product
  FROM public.products
  WHERE id = _product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;

  IF _delta IS NULL OR _delta = 0 THEN
    RETURN v_product;
  END IF;

  v_quantity := abs(_delta);
  v_type := CASE WHEN _delta > 0 THEN 'in' ELSE 'out' END;
  v_new_quantity := v_product.quantity + _delta;

  IF v_new_quantity < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK:%', v_product.designation;
  END IF;

  INSERT INTO public.stock_movements (
    product_id, type, quantity, length, width, surface, notes, created_by, taken_by
  ) VALUES (
    _product_id, v_type, v_quantity, COALESCE(v_product.length, 0), COALESCE(v_product.width, 0),
    round(v_quantity * COALESCE(v_product.length, 0) * COALESCE(v_product.width, 0), 2),
    _notes, auth.uid(), _taken_by
  );

  UPDATE public.products
  SET
    quantity = v_new_quantity,
    surface = round(v_new_quantity * COALESCE(length, 0) * COALESCE(width, 0), 2)
  WHERE id = _product_id
  RETURNING * INTO v_product;

  RETURN v_product;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_product(_product_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.has_any_role(auth.uid(), ARRAY['admin', 'magasinier']::public.app_role[]) THEN
    RAISE EXCEPTION 'Insufficient permission to delete a product';
  END IF;

  PERFORM 1 FROM public.products WHERE id = _product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.discharges WHERE product_id = _product_id)
     OR EXISTS (SELECT 1 FROM public.discharge_items WHERE product_id = _product_id) THEN
    RAISE EXCEPTION 'PRODUCT_IN_USE';
  END IF;

  DELETE FROM public.products WHERE id = _product_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.merge_products(_source_id uuid, _target_id uuid)
RETURNS public.products
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source public.products;
  v_target public.products;
  v_quantity numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.has_any_role(auth.uid(), ARRAY['admin', 'magasinier']::public.app_role[]) THEN
    RAISE EXCEPTION 'Insufficient permission to merge products';
  END IF;

  IF _source_id = _target_id THEN
    RAISE EXCEPTION 'Cannot merge a product with itself';
  END IF;

  PERFORM 1
  FROM public.products
  WHERE id IN (_source_id, _target_id)
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_source FROM public.products WHERE id = _source_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source product not found';
  END IF;

  SELECT * INTO v_target FROM public.products WHERE id = _target_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target product not found';
  END IF;

  v_quantity := COALESCE(v_source.quantity, 0) + COALESCE(v_target.quantity, 0);

  UPDATE public.discharges SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.discharge_items SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.stock_movements SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.damage_reports SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.withdrawal_requests SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.caisse_items SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.caisse_movements SET product_id = _target_id WHERE product_id = _source_id;
  UPDATE public.purchase_requests SET product_id = _target_id WHERE product_id = _source_id;

  -- supplier_products has a unique (supplier_id, product_id) constraint.
  DELETE FROM public.supplier_products sp
  WHERE sp.product_id = _source_id
    AND EXISTS (
      SELECT 1
      FROM public.supplier_products existing
      WHERE existing.supplier_id = sp.supplier_id
        AND existing.product_id = _target_id
    );
  UPDATE public.supplier_products SET product_id = _target_id WHERE product_id = _source_id;

  UPDATE public.products
  SET
    quantity = v_quantity,
    surface = round(v_quantity * COALESCE(length, 0) * COALESCE(width, 0), 2),
    brand = CASE WHEN COALESCE(brand, '') = '' THEN COALESCE(v_source.brand, '') ELSE brand END,
    brand_logo = CASE WHEN COALESCE(brand_logo, '') = '' THEN COALESCE(v_source.brand_logo, '') ELSE brand_logo END,
    image_url = COALESCE(NULLIF(image_url, ''), v_source.image_url)
  WHERE id = _target_id
  RETURNING * INTO v_target;

  DELETE FROM public.products WHERE id = _source_id;

  RETURN v_target;
END;
$$;

-- Editing a discharge (admin/magasinier) can remove item lines, so the item
-- delete policy must match the discharge edit permission.
DROP POLICY IF EXISTS "Discharge items deletable by authenticated" ON public.discharge_items;
DROP POLICY IF EXISTS "Discharge items deletable by admin" ON public.discharge_items;
CREATE POLICY "Discharge items deletable by role" ON public.discharge_items FOR DELETE TO authenticated
  USING (public.has_any_role(auth.uid(), ARRAY['admin', 'magasinier']::public.app_role[]));

REVOKE ALL ON FUNCTION public.apply_stock_movement(uuid, text, numeric, numeric, numeric, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.apply_stock_delta(uuid, numeric, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_product(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.merge_products(uuid, uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.apply_stock_movement(uuid, text, numeric, numeric, numeric, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_stock_delta(uuid, numeric, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_product(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.merge_products(uuid, uuid) TO authenticated, service_role;
