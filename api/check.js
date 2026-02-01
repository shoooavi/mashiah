const yahooFinance = require('yahoo-finance2').default;
const googleTrends = require('google-trends-api');
const Parser = require('rss-parser');
const parser = new Parser();

// פונקציית עזר לטיפול בשגיאות ושמירה על יציבות
async function safeExecute(fn, fallbackValue) {
    try {
        return await fn();
    } catch (error) {
        console.error("Error in module:", error.message);
        return fallbackValue;
    }
}

export default async function handler(req, res) {
    // הגדרת CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');

    try {
        // 1. בדיקת שבת (זמן הלכתי) - Hebcal
        const date = new Date();
        const yyyy = date.getFullYear();
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const dd = String(date.getDate()).padStart(2, '0');
        
        const hebcalRes = await fetch(`https://www.hebcal.com/shabbat?cfg=json&geonameid=281184&M=on&gy=${yyyy}&gm=${mm}&gd=${dd}`);
        const hebcalData = await hebcalRes.json();
        
        // בדיקה האם כרגע שבת או חג בירושלים
        // הערה: Hebcal נותן זמני כניסה. כאן נבדוק אם יש "title" של פרשת שבוע או חג להיום בערב/מחר
        // לצורך הפשטות: אם הפלט מכיל נרות שבת להיום - נאפס (בפועל אפשר לשכלל לבדיקת שעה מדויקת)
        const isShabbatNow = hebcalData.items.some(item => item.category === 'candles'); 
        
        // אם היום יום שישי אחה"צ או שבת - המדד מתאפס (אין משיח בשבת/חג לפי חלק מהדעות, או שאין להשתמש באפליקציה)
        // שים לב: זהו תנאי מחמיר לדמו.
        if (isShabbatNow && date.getDay() === 6) { // אם שישי ויש הדלקת נרות
             return res.status(200).json({
                totalScore: 0,
                status: "שבת שלום",
                details: { message: "אין משיח בא בשבת (או לפחות האפליקציה נחה)" }
             });
        }

        // 2. מדד הכלכלה ("תכלה פרוטה מהכיס")
        const financeData = await safeExecute(async () => {
            const sp500 = await yahooFinance.quote('^GSPC');
            const usdIls = await yahooFinance.quote('ILS=X'); // כמה שקלים שווה דולר
            
            // לוגיקה: ירידה ב-S&P או שקל חלש (דולר גבוה) = סימן גאולה
            const marketCrash = sp500.regularMarketChangePercent < 0; 
            const shekelWeak = usdIls.regularMarketPrice > 3.7; // רף שרירותי
            
            let score = 10; // בסיס
            if (marketCrash) score += 15;
            if (shekelWeak) score += 10;
            
            return { score, text: marketCrash ? "השווקים בירידה" : "יציבות יחסית", value: `${sp500.regularMarketChangePercent?.toFixed(2)}%` };
        }, { score: 10, text: "אין נתונים", value: "N/A" });

        // 3. מדד הקיטוב ("חוצפה יסגא") - Google News
        const newsData = await safeExecute(async () => {
            const feed = await parser.parseURL('https://news.google.com/rss/search?q=חרדים+OR+מחאה+OR+עימות+OR+קרע&hl=he&gl=IL&ceid=IL:he');
            const keywords = ['חרדים', 'בושה', 'קיטוב', 'שנאה', 'קרע', 'מחאה'];
            let count = 0;
            
            // סריקת 15 הכותרות הראשונות
            feed.items.slice(0, 15).forEach(item => {
                keywords.forEach(word => {
                    if (item.title.includes(word)) count++;
                });
            });

            // ככל שיש יותר מילות קיטוב, הציון עולה
            let score = Math.min(count * 3, 30); // מקסימום 30 נקודות
            return { score, text: count > 5 ? "הרוחות סוערות" : "שקט יחסי", value: `${count} כתבות` };
        }, { score: 5, text: "רגיעה", value: "0" });

        // 4. מדד היסח הדעת - Google Trends
        const trendsData = await safeExecute(async () => {
            // שים לב: Google Trends לעיתים חוסם שרתים. אם נכשל, נחזיר ערך "בהיסח הדעת" (גבוה) כברירת מחדל
            try {
                const trends = await googleTrends.interestOverTime({ keyword: 'משיח', startTime: new Date(Date.now() - (4 * 60 * 60 * 1000)) });
                const data = JSON.parse(trends);
                const timeline = data.default.timelineData;
                const lastPoint = timeline[timeline.length - 1]?.value[0] || 50;
                
                // ככל שהערך נמוך יותר (פחות מחפשים) -> היסח הדעת גדול יותר -> ציון גבוה יותר
                let score = 0;
                if (lastPoint < 20) score = 30;
                else if (lastPoint < 50) score = 15;
                else score = 5;

                return { score, text: lastPoint < 30 ? "הציבור לא מתעניין" : "יש התעוררות", value: `נפח: ${lastPoint}` };
            } catch (e) {
                // במקרה של חסימה, נניח שהציבור לא מתעניין (לטובת הגאולה)
                return { score: 25, text: "היסח הדעת מוחלט (No Data)", value: "נמוך" };
            }
        }, { score: 20, text: "נתונים חסרים", value: "-" });

        // שקלול סופי
        // בסיס קבוע של "ציפייה לישועה" (10 נקודות)
        let totalScore = 10 + financeData.score + newsData.score + trendsData.score;
        if (totalScore > 99) totalScore = 99.9; // תמיד משאירים מקום לאמונה

        res.status(200).json({
            totalScore: Math.round(totalScore),
            metrics: {
                finance: financeData,
                news: newsData,
                trends: trendsData
            }
        });

    } catch (error) {
        res.status(500).json({ error: "תקלה בחישוב הקץ", details: error.message });
    }
}