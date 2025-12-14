require('dotenv').config();
const express = require('express');
const path = require('path');
const apiApp = require('./api/index');

// 新しいExpressアプリを作成（静的ファイルとAPIルートを統合）
const app = express();

// APIルート（api/index.jsで定義されたルートを使用）
// /api/* へのリクエストは apiApp に処理される
app.use('/api', apiApp);

// 静的ファイルの配信（publicディレクトリ）
// 静的ファイルは /api/* 以外のパスで配信される
app.use(express.static(path.join(__dirname, 'public')));

// すべてのルートに対してindex.htmlを返す（SPA用）
// /api/* 以外のすべてのルートが index.html を返す
app.get('*', (req, res) => {
    // APIルートでない場合のみindex.htmlを返す
    if (!req.path.startsWith('/api')) {
        res.sendFile(path.join(__dirname, 'public', 'index.html'));
    }
});

// ローカル開発用のサーバー起動（Vercel環境では実行されない）
const PORT = process.env.PORT || 3000;

// Vercel環境ではサーバーを起動しない
if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`開発サーバーが http://localhost:${PORT} で起動しました`);
    });
}

module.exports = app;
