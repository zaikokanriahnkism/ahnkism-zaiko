-- スタッフ購入：修正で全部の項目（日付・スタッフ・店舗・商品・数・単価・集金先・在庫から引くか・ディーラー・中身・メモ）を直せる
-- ・在庫から引く記録は、いったん消して、直した内容で作り直す
-- ・まとめて登録した塊の1点だけ日付・スタッフ・店舗・集金先・在庫・ディーラーを変えたら、その1点は塊から外す
create or replace function public.update_staff_purchase_full(
  p_id uuid, p_purchased_on date, p_staff_id bigint, p_store_id bigint, p_product_id bigint, p_item_name text,
  p_quantity integer, p_unit_price integer, p_kind text, p_deduct_stock boolean,
  p_dealer text default null, p_item_detail text default null, p_note text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_row public.staff_purchases;
  v_staff text;
  v_item text := nullif(trim(p_item_name), '');
  v_dealer text := nullif(trim(p_dealer), '');
  v_detail text := nullif(trim(p_item_detail), '');
  v_deduct boolean := coalesce(p_deduct_stock, false);
  v_movement uuid;
  v_batch uuid;
begin
  perform public.require_hq();
  select * into v_row from public.staff_purchases where id = p_id for update;
  if v_row.id is null then raise exception '記録が見つかりません'; end if;
  if v_row.kind = 'legacy' then raise exception '過去分はこの修正では直せません'; end if;
  if p_purchased_on is null then raise exception '日付を入れてください'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception '数は1以上で入力してください'; end if;
  if p_unit_price is null or p_unit_price < 0 then raise exception '単価を入力してください'; end if;
  if p_kind not in ('store_stock', 'personal_order') then raise exception '集金先を選んでください'; end if;
  select name into v_staff from public.staff where id = p_staff_id;
  if v_staff is null then raise exception 'スタッフを選んでください'; end if;
  if p_store_id is null then raise exception '店舗を選んでください'; end if;
  if p_product_id is null and v_item is null then raise exception '商品を選ぶか、商品名を入力してください'; end if;
  if p_product_id is not null and v_item is not null then raise exception '商品の選択と商品名の入力は、どちらか一方にしてください'; end if;
  if exists (select 1 from public.products where id = p_product_id and trim(name) = 'その他') then
    v_deduct := false;
    if v_detail is null then raise exception '「その他」は中身（例：ヘアオイル試供品）を入力してください'; end if;
  end if;
  if v_item is not null and v_deduct then raise exception '一覧にない商品は、在庫から引かないときだけ登録できます'; end if;
  if p_kind = 'personal_order' and v_dealer is null then raise exception 'ディーラー支払いのときは、ディーラーを選んでください'; end if;
  if p_kind = 'store_stock' then v_dealer := null; end if;
  if v_row.handed_on is not null and (p_kind <> v_row.kind or v_dealer is distinct from v_row.dealer) then
    raise exception 'ディーラーに渡した記録は、集金先・ディーラーを変えられません。先に「渡した」を取り消してください';
  end if;
  if v_deduct and not exists (select 1 from public.store_products where store_id = p_store_id and product_id = p_product_id) then
    raise exception 'この店舗で取り扱っていない商品です。在庫から引く場合は、その店舗の取扱商品を選んでください';
  end if;

  -- 在庫の記録は作り直す
  perform set_config('app.staff_purchase_op', '1', true);
  if v_row.movement_id is not null then
    update public.staff_purchases set movement_id = null, deduct_stock = false where id = p_id;
    delete from public.inventory_movements where id = v_row.movement_id;
  end if;
  if v_deduct then
    insert into public.inventory_movements (store_id, product_id, occurred_on, quantity, movement_type, note, created_by)
    values (p_store_id, p_product_id, p_purchased_on, -p_quantity, 'personal_sale',
            'スタッフ購入 ' || v_staff || coalesce('（' || v_detail || '）', ''), auth.uid())
    returning id into v_movement;
  end if;
  perform set_config('app.staff_purchase_op', '', true);

  v_batch := v_row.batch_id;
  if v_batch is not null and (p_purchased_on <> v_row.purchased_on or p_staff_id is distinct from v_row.staff_id
      or p_store_id is distinct from v_row.store_id or p_kind <> v_row.kind or v_deduct <> v_row.deduct_stock
      or v_dealer is distinct from v_row.dealer) then
    v_batch := null;
  end if;

  update public.staff_purchases
     set purchased_on = p_purchased_on, staff_id = p_staff_id, store_id = p_store_id,
         product_id = p_product_id, item_name = v_item, item_detail = v_detail,
         quantity = p_quantity, unit_price = p_unit_price, kind = p_kind, deduct_stock = v_deduct,
         dealer = v_dealer, movement_id = v_movement, batch_id = v_batch, note = nullif(trim(p_note), '')
   where id = p_id;
end;
$$;
revoke all on function public.update_staff_purchase_full(uuid, date, bigint, bigint, bigint, text, integer, integer, text, boolean, text, text, text) from public;
grant execute on function public.update_staff_purchase_full(uuid, date, bigint, bigint, bigint, text, integer, integer, text, boolean, text, text, text) to authenticated;
