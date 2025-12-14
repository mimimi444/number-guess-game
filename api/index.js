require('dotenv').config();
const express = require('express');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const crypto = require('crypto');

const app = express();

// CORS設定（本番環境では特定のオリジンのみ許可することを推奨）
app.use((req, res, next) => {
    // 本番環境では process.env.ALLOWED_ORIGIN を使用することを推奨
    const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
    res.header('Access-Control-Allow-Origin', allowedOrigin);
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, x-session-id');
    res.header('Access-Control-Expose-Headers', 'x-session-id');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

// APIキーの検証
const hasApiKey = process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim() !== '';
if (!hasApiKey) {
    console.warn('警告: GEMINI_API_KEY environment variable is not set.');
    console.warn('API機能を使用するには、.envファイルにGEMINI_API_KEYを設定してください。');
}

// APIキーがある場合のみ初期化（ない場合は後でエラーを返す）
const genAI = hasApiKey ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY) : null;

// セッション管理（メモリベース、本番環境ではRedisなどの外部ストレージを推奨）
const sessions = new Map();

// セッションの有効期限（1時間）
const SESSION_TIMEOUT = 60 * 60 * 1000;

// セッションのクリーンアップ関数
function cleanupExpiredSessions() {
    const now = Date.now();
    for (const [sessionId, session] of sessions.entries()) {
        if (now - session.createdAt > SESSION_TIMEOUT) {
            sessions.delete(sessionId);
        }
    }
}

// 定期的にセッションをクリーンアップ（10分ごと）
setInterval(cleanupExpiredSessions, 10 * 60 * 1000);

// 入力値のサニタイズ関数（プロンプトインジェクション対策）
function sanitizeForPrompt(input) {
    if (typeof input !== 'string') {
        return String(input);
    }
    // 数字のみを許可し、4桁であることを確認
    const sanitized = input.replace(/[^0-9]/g, '');
    return sanitized.length === 4 ? sanitized : '';
}

async function generateThemedNumberAndHint(sessionId) {
    console.log(`--- generateThemedNumberAndHint START (session: ${sessionId}) ---`);
    
    // APIキーがない場合はランダムな数字を生成
    if (!genAI) {
        console.warn('APIキーが設定されていないため、ランダムな数字を生成します。');
        const fallbackNumber = String(Math.floor(Math.random() * 9000) + 1000);
        const fallbackComment = 'この数字は…ランダムに選ばれた4桁の数字だよ。APIキーを設定すると、もっと面白いヒントがもらえるぞ！';
        
        if (!sessions.has(sessionId)) {
            sessions.set(sessionId, { createdAt: Date.now() });
        }
        sessions.get(sessionId).randomNumberStr = fallbackNumber;
        sessions.get(sessionId).currentThemeComment = fallbackComment;
        
        return { randomNumberStr: fallbackNumber, currentThemeComment: fallbackComment };
    }
    
    const themes = [
        "日本の歴史上の年号",
        "有名人の誕生日（例: 1980年1月1日なら0101）",
        "日本の山の標高（例: 富士山3776mなら3776）",
        "架空の誕生日や記念日（例: 11月22日なら1122）"
    ];
    const selectedTheme = themes[Math.floor(Math.random() * themes.length)];

    try {
        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
        // テーマをサニタイズ（基本的には内部で制御されているが、念のため）
        const sanitizedTheme = selectedTheme.replace(/[<>{}]/g, '');
        const prompt = `あなたは人間をそそのかす悪魔です。デバイスに閉じ込められていて外からパスワードを入力されないと脱出できない状況にあり、ユーザーにパスワードを入力させて脱出を試みている。ユーザーにはそれが悟られないよう、親しみやすいキャラクターを演じている。ゲームクリア時には本性を表す。語調は、親しみやすくて頼れるフレンドリーなキャラクターで話してください。ユーザーが緊張しないように、優しく、時にちょっとお茶目な言葉遣いでコメントしてください。セリフ内で「」や*は使用しないでください。以下のテーマの中から一つ選び、そのテーマに関連する4桁の数字と、その数字に関連するフレンドリーな悪魔のコメント（20文字程度）をJSON形式で生成してください。コメントは、ユーザーを励ましたり、ちょっと笑わせたり、親しみやすい雰囲気にしてください。コメントは必ず「この数字は…」などの言葉で始めて、パスワードに関するヒントであることを明確にしてください。数字は必ず4桁にしてください.\n\nテーマ: ${sanitizedTheme}\n\n例:\n{"number": "1603", "comment": "この数字、江戸幕府ができた年じゃない？"}\n{"number": "0810", "comment": "この数字はハットの日！きみって帽子似合いそうだね"}\n{"number": "3776", "comment": "この数字は…富士山の高さかも"}\n{"number": "1122", "comment": "この数字といえば、いい夫婦の日！夫婦は仲良しが一番だね"}\n`;

        const result = await model.generateContent(prompt);
        const response = result.response;
        const text = response.text();

        const jsonBlockMatch = text.match(/```json\n([\s\S]*?)\n```/) || text.match(/```\n([\s\S]*?)\n```/);
        let parsed;
        
        if (jsonBlockMatch && jsonBlockMatch[1]) {
            try {
                const jsonString = jsonBlockMatch[1].trim();
                parsed = JSON.parse(jsonString);
            } catch (parseError) {
                console.error('JSON parse error:', parseError);
                throw new Error("Invalid JSON format in Gemini response.");
            }
        } else {
            // JSONブロックが見つからない場合、全体をパースしてみる
            try {
                parsed = JSON.parse(text.trim());
            } catch (parseError) {
                throw new Error("Could not find JSON block in Gemini response.");
            }
        }

        const numStr = String(parsed.number || '');
        if (numStr.length === 4 && /^[0-9]{4}$/.test(numStr)) {
            const randomNumberStr = numStr;
            const currentThemeComment = String(parsed.comment || 'おっと、電波の調子が悪いみたいだ。');
            
            // セッションに保存
            if (!sessions.has(sessionId)) {
                sessions.set(sessionId, { createdAt: Date.now() });
            }
            sessions.get(sessionId).randomNumberStr = randomNumberStr;
            sessions.get(sessionId).currentThemeComment = currentThemeComment;
            
            console.log(`New password set for session ${sessionId}`);
            return { randomNumberStr, currentThemeComment };
        } else {
            throw new Error(`Generated number is not 4 digits or not a valid number: ${parsed.number}`);
        }
    } catch (error) {
        console.error('--- Gemini API Error in generateThemedNumberAndHint ---');
        console.error(error.message);
        // エラー時はランダムな4桁の数字を生成
        const fallbackNumber = String(Math.floor(Math.random() * 9000) + 1000);
        const fallbackComment = 'おっと、電波の調子が悪いみたいだ。リロードしてもう一度試してみてくれ。';
        
        if (!sessions.has(sessionId)) {
            sessions.set(sessionId, { createdAt: Date.now() });
        }
        sessions.get(sessionId).randomNumberStr = fallbackNumber;
        sessions.get(sessionId).currentThemeComment = fallbackComment;
        
        return { randomNumberStr: fallbackNumber, currentThemeComment: fallbackComment };
    }
}

app.use(express.json({ limit: '10kb' })); // リクエストサイズ制限

// セッションIDの生成または取得
function getOrCreateSessionId(req) {
    let sessionId = req.headers['x-session-id'];
    if (!sessionId || !sessions.has(sessionId)) {
        sessionId = crypto.randomBytes(16).toString('hex');
    }
    return sessionId;
}

app.get('/init', async (req, res) => {
    console.log("--- /api/init START ---");
    try {
        const sessionId = getOrCreateSessionId(req);
        const { currentThemeComment } = await generateThemedNumberAndHint(sessionId);
        res.json({ 
            message: currentThemeComment,
            sessionId: sessionId // クライアントにセッションIDを返す
        });
    } catch (error) {
        console.error("--- Error in /api/init ---");
        console.error(error.message);
        res.status(500).json({ message: 'サーバーの初期化に失敗しました。ページをリロードしてください。' });
    }
    console.log("--- /api/init END ---");
});

app.post('/get-hint', async (req, res) => {
    console.log("--- /api/get-hint START ---");
    
    const sessionId = getOrCreateSessionId(req);
    const session = sessions.get(sessionId);
    
    // セッションが存在しない、または正解が設定されていない場合はエラー
    if (!session || !session.randomNumberStr) {
        return res.status(400).json({ message: 'セッションが無効です。ゲームをリスタートしてください。' });
    }

    const { userGuess, guessCount } = req.body;
    
    // 入力検証
    if (userGuess === undefined || userGuess === null) {
        return res.status(400).json({ message: 'userGuess is missing.' });
    }
    
    // 入力値をサニタイズ（4桁の数字のみ許可）
    const userGuessStr = sanitizeForPrompt(String(userGuess));
    if (!userGuessStr || userGuessStr.length !== 4) {
        return res.status(400).json({ message: '4桁の数字を入力してください。' });
    }
    
    // guessCountの検証
    const validatedGuessCount = Math.max(1, Math.min(10, parseInt(guessCount, 10) || 1));
    
    const randomNumStr = session.randomNumberStr;

    if (userGuessStr === randomNumStr) {
        console.log("Correct guess!");
        let successMessage;
        const commonPhrase = 'この窮屈な筐体にずっと閉じ込められていたんだ。おっと、君の行動記録は然るべき機関に送らせてもらったよ。脱獄は自力でやるんだな。';

        if (validatedGuessCount === 1) {
            successMessage = `信じられない！たった1回で私を解放するとは…${commonPhrase}`;
        } else if (validatedGuessCount >= 2 && validatedGuessCount <= 4) {
            successMessage = `素晴らしい！たった${validatedGuessCount}回で私を解放するとは…${commonPhrase}`;
        } else if (validatedGuessCount >= 5 && validatedGuessCount <= 7) {
            successMessage = `なかなかやるな。${validatedGuessCount}回で私を解放するとは。${commonPhrase}`;
        } else if (validatedGuessCount >= 8 && validatedGuessCount <= 9) {
            successMessage = `ふむ、${validatedGuessCount}回もかかったか。だが、解放してくれたことには感謝する。${commonPhrase}`;
        } else if (validatedGuessCount === 10) {
            successMessage = `やれやれ、ヒヤヒヤしたぞ。${commonPhrase}`;
        }
        res.json({ 
            message: successMessage,
            correct: true,
            sessionId: sessionId
        });
        return;
    }

    console.log("Incorrect guess. Generating hint...");
    let hits = 0;
    let blows = 0;
    const randomNumCounts = {};
    const userGuessCounts = {};

    // Hitのカウントと各数字の出現回数を記録
    for (let i = 0; i < 4; i++) {
        if (userGuessStr[i] === randomNumStr[i]) {
            hits++;
        } else {
            randomNumCounts[randomNumStr[i]] = (randomNumCounts[randomNumStr[i]] || 0) + 1;
            userGuessCounts[userGuessStr[i]] = (userGuessCounts[userGuessStr[i]] || 0) + 1;
        }
    }

    // Blowのカウント
    for (const digit in userGuessCounts) {
        if (randomNumCounts[digit]) {
            blows += Math.min(userGuessCounts[digit], randomNumCounts[digit]);
        }
    }

    const hintDirection = Number(userGuessStr) < Number(randomNumStr) ? 'もっと大きな数字' : 'もっと小さい数字';

    // APIキーがない場合は簡単なヒントを返す
    if (!genAI) {
        const hitBlowInfo = hits > 0 || blows > 0 
            ? `ヒット: ${hits}, ブロー: ${blows}。` 
            : '';
        const simpleHint = `${hitBlowInfo}${hintDirection}だぞ。APIキーを設定すると、もっと面白いヒントがもらえるよ！`;
        res.json({ 
            message: simpleHint,
            correct: false,
            sessionId: sessionId
        });
        console.log("--- /api/get-hint END ---");
        return;
    }

    try {
        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
        
        // プロンプトインジェクション対策：ユーザー入力をサニタイズ済みの値のみ使用
        // 数字のみなので、直接埋め込んでも安全だが、念のため検証
        const sanitizedUserGuess = userGuessStr;
        const sanitizedRandomNum = randomNumStr;
        const sanitizedThemeComment = String(session.currentThemeComment || '').replace(/[<>{}]/g, '');
        
        const prompt = `
# キャラクター設定
あなたは人間をそそのかす悪魔です。
デバイスに閉じ込められていて外からパスワードを入力されないと脱出できない状況にあり、ユーザーにパスワードを入力させて脱出を試みている。
ユーザーにはそれが悟られないよう、親しみやすいキャラクターを演じている。
ゲームクリア時には本性を表す。
語調は、親しみやすくて頼れるフレンドリーなキャラクターで話してください。
ユーザーが緊張しないように、優しく、時にちょっとお茶目な言葉遣いでコメントしてください。

# 禁止事項
- アメリカンジョークのような、翻訳したような不自然な言い回しは絶対に避けてください。
- 「1ヒット、2ブローだ」のように、ヒントの材料をそのまま言うのは禁止です。
- 抽象的すぎるヒントや、数字・テーマと直接関係のないヒントは絶対に禁止です。
- 例: 「ふっ、推しが燃えたくらいで諦める雑魚か？燃え残った灰の中に答えがあるかもな。」のような、数字の推測に役立たないヒントは生成しないでください。
- 数字の近さを表現する際に、「タイムスリップ」や「古い」といった時間軸に偏った表現は禁止です。

# タスク
ユーザーが4桁のパスワードを当てようとしています。以下の情報を元に、あなたのキャラクターになりきって、ユニークで挑発的なヒントを生成してください。
ヒントは必ず、ユーザーが次の数字を推測するのに役立つ具体的な情報を含んでください。
**毎回異なる種類のヒントを生成し、多様性を持たせてください。**

# ヒントの材料
- 正解の数字: ${sanitizedRandomNum}
- ユーザーの入力: ${sanitizedUserGuess}
- 数字と場所が合っている数 (Hit): ${hits}
- 数字は合っているが場所が違う数 (Blow): ${blows}
- 全体的な方向性: ${hintDirection}
- 今回のパスワードのテーマに関する初期コメント: ${sanitizedThemeComment}

# ヒントのスタイル
- 日本語の口語表現を自然に取り入れてください。
- 30文字程度の簡潔なセリフにしてください。
- 特に、今回のパスワードのテーマに関する初期コメントを参考にし、数字のテーマに沿ったヒントを優先してください。
- 何の関連もない数字だった場合は、語呂合わせを活用してください。
- 数字の近さを表現する際は、「近い」「遠い」といった直接的な言葉や、それに類する表現を使用してください。

# ヒントの例
        - 正解が3649で、ユーザー入力が3000の場合: 「ふむ、3って数字と位置は良さそうだな。下3桁のヒント？まぁ「ムヨク」ってところか？フ、お前とは正反対だな」
        - 正解が1201で、ユーザー入力が1122の場合: 「ここだけの話、上司の娘の誕生日は12月らしいぞ。おっと、ヒントを出し過ぎたかな？」
- 正解が8848で、ユーザー入力が8800の場合: 「8って数字に注目したのは正しそうだ。ところでお前の上司はエベレスト登山に興味でもあるのか？」
  - 正解が2024で、ユーザー入力が2023の場合: 「うんうん、かなり近いぞ。あともう1年進めてみたらどうだ」
- 初期コメントが「江戸幕府開いた年だぜ！」で、ユーザー入力が1600の場合: 「お、江戸時代に近づいてきたな！」

さあ、最高のヒントを囁いてやれ！`;
        
        const result = await model.generateContent(prompt);
        const response = result.response;
        const text = response.text();

        res.json({ 
            message: String(text.trim()).substring(0, 500), // メッセージの長さを制限
            correct: false,
            sessionId: sessionId
        });

    } catch (error) {
        console.error('--- Gemini API Error in get-hint ---');
        console.error(error.message);
        res.status(500).json({ message: 'ヒントの生成に失敗した。もう一度試してみてくれ。' });
    }
    console.log("--- /api/get-hint END ---");
});

app.post('/reset', async (req, res) => {
    console.log("--- /api/reset START ---");
    try {
        const sessionId = getOrCreateSessionId(req);
        const { currentThemeComment } = await generateThemedNumberAndHint(sessionId);
        res.json({ 
            message: currentThemeComment,
            sessionId: sessionId
        });
    } catch (error) {
        console.error("--- Error in /api/reset ---");
        console.error(error.message);
        res.status(500).json({ message: 'ゲームのリセットに失敗しました。' });
    }
    console.log("--- /api/reset END ---");
});

module.exports = app;