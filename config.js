// Supabase 連線設定（部署者填入）
// SUPABASE_URL：例如 https://xxxxxxxx.supabase.co
// SUPABASE_PUBLISHABLE_KEY：Supabase 後台的 publishable key（設計上可公開，
//   真正的存取控制在 supabase.sql 的 RPC 與家庭碼）。
// 兩者留空時程式只用本機 localStorage，不同步。
window.PRODUCT_TRACKER_CONFIG = {
  SUPABASE_URL: "https://bdhmxfnfoqqclxnnhxnb.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable__5WodH8c4htw1GBjclTCHw_58sng6Nk"
};
