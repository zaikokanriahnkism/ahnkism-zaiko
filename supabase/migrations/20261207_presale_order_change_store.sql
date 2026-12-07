-- 先行予約：本部は予約の修正で店舗を変えられる（例：LABOで取った予約をeluで渡す）
-- ・これまでは修正で店舗を変えると「予約が見つかりません」になっていた
-- ・店舗の予約ページ（合言葉＋暗証番号）からは、今までどおり自分の店舗の予約だけ修正できる
do $$
declare
  v_def text;
  v_check text := E'    if not found or v_existing.store_id <> p_store_id then\n      raise exception ''予約が見つかりません'';\n    end if;';
  v_update text := E'    update public.presale_orders\n    set reserved_on = coalesce';
begin
  v_def := pg_get_functiondef('public.save_presale_order(bigint,text,text,jsonb)'::regprocedure);
  if position(v_check in v_def) = 0 or position(v_update in v_def) = 0 then
    raise exception 'save_presale_order の形が想定と違います';
  end if;
  v_def := replace(v_def, v_check,
    E'    if not found then\n      raise exception ''予約が見つかりません'';\n    end if;\n'
    || E'    -- 店舗を変えられるのは本部だけ\n'
    || E'    if v_existing.store_id <> p_store_id and not exists (select 1 from public.user_profiles up where up.user_id = auth.uid() and up.role = ''hq'') then\n'
    || E'      raise exception ''予約が見つかりません'';\n    end if;');
  v_def := replace(v_def, v_update, E'    update public.presale_orders\n    set store_id = p_store_id,\n        reserved_on = coalesce');
  execute v_def;
end;
$$;
