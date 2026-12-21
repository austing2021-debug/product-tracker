// Supabase 連線設定（部署者填入）
// SUPABASE_URL：例如 https://xxxxxxxx.supabase.co
// SUPABASE_PUBLISHABLE_KEY：Supabase 後台的 publishable key（設計上可公開，
//   真正的存取控制在 supabase.sql 的 RPC 與家庭碼）。
// 兩者留空時程式只用本機 localStorage，不同步。
window.PRODUCT_TRACKER_CONFIG = {
  SUPABASE_URL: "https://sprrurptghjkxvwstukn.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNwcnJ1cnB0Z2hqa3h2d3N0dWtuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njg5NjcyOTMsImV4cCI6MjA4NDU0MzI5M30.IoOY-gdM7qXPEm3DildpEOq_e3jpTfQLa19X7G6iImw"
};
