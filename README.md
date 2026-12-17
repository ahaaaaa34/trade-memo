# トレードメモ（PWA）

LINEみたいに「写真＋文字」を送って、トレードごとにまとめて残すメモ。
iPad などでホーム画面に追加して使う。データは Supabase に保存する（Android 版と同じデータ）。

- このリポジトリのファイルが、そのまま GitHub Pages で公開される
- コードの中にキーやトレード記録は入っていない（Supabase の URL とキーは、最初に開いたときに端末の中にだけ保存する）
- `supabase/schema.sql` … Supabase の SQL Editor で1回だけ実行する
