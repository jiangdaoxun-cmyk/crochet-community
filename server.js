// server.js - 钩织爱好者社区工具
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');
const session = require('express-session');

const app = express();
const PORT = 3000;

// 确保上传目录存在
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);

// 配置 multer 存储
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, unique + path.extname(file.originalname));
    }
});
const upload = multer({ storage, limits: { fileSize: 20 * 1024 * 1024 } });

// 中间件
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(session({
    secret: 'crochet_secret_key',
    resave: false,
    saveUninitialized: true,
    cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 } // 7天
}));
app.use('/uploads', express.static(uploadDir));
app.use(express.static(path.join(__dirname, 'public')));

// 初始化数据库
const db = new sqlite3.Database('./crochet.db');
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nickname TEXT,
        phone TEXT UNIQUE,
        wechat_openid TEXT UNIQUE,
        avatar TEXT,
        bio TEXT,
        is_public_yarn INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS yarns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        brand TEXT,
        material TEXT,
        color TEXT,
        color_image TEXT,
        thickness TEXT,
        total_amount REAL,
        unit TEXT,
        remaining REAL,
        threshold REAL,
        is_favorite INTEGER DEFAULT 0,
        purchase_price REAL,
        purchase_link TEXT,
        purchase_date TEXT,
        FOREIGN KEY(user_id) REFERENCES users(id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        title TEXT,
        content TEXT,
        category TEXT,
        difficulty TEXT,
        tags TEXT,
        images TEXT,
        attachment TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS post_yarn_usage (
        post_id INTEGER,
        yarn_id INTEGER,
        used_amount REAL,
        PRIMARY KEY(post_id, yarn_id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        post_id INTEGER,
        user_id INTEGER,
        parent_id INTEGER DEFAULT 0,
        content TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(post_id) REFERENCES posts(id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS likes (
        user_id INTEGER,
        post_id INTEGER,
        PRIMARY KEY(user_id, post_id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS favorites (
        user_id INTEGER,
        post_id INTEGER,
        PRIMARY KEY(user_id, post_id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS follows (
        follower_id INTEGER,
        followee_id INTEGER,
        PRIMARY KEY(follower_id, followee_id)
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        type TEXT,
        from_user_id INTEGER,
        post_id INTEGER,
        comment_id INTEGER,
        is_read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS blocked_post_notifications (
        user_id INTEGER,
        post_id INTEGER,
        PRIMARY KEY(user_id, post_id)
    )`);
});

// 辅助函数
const getCurrentUser = (req) => {
    if (req.session.userId) {
        return new Promise((resolve, reject) => {
            db.get('SELECT * FROM users WHERE id = ?', [req.session.userId], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });
    }
    return Promise.resolve(null);
};

// 生成游客session
app.post('/api/visitor', (req, res) => {
    req.session.userId = null;
    req.session.isVisitor = true;
    res.json({ success: true, isVisitor: true });
});

// 登录/注册
app.post('/api/auth/login', (req, res) => {
    const { phone, wechat_openid, nickname } = req.body;
    let condition = phone ? { key: 'phone', value: phone } : (wechat_openid ? { key: 'wechat_openid', value: wechat_openid } : null);
    if (!condition) return res.status(400).json({ error: '需要手机号或微信openid' });
    
    const sql = `SELECT * FROM users WHERE ${condition.key} = ?`;
    db.get(sql, [condition.value], (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        if (user) {
            req.session.userId = user.id;
            req.session.isVisitor = false;
            res.json({ success: true, user });
        } else {
            const insertSql = `INSERT INTO users (${condition.key}, nickname, avatar) VALUES (?, ?, ?)`;
            const defaultNick = nickname || (phone ? `织友${Math.floor(Math.random()*10000)}` : '新织友');
            db.run(insertSql, [condition.value, defaultNick, '/default-avatar.png'], function(err) {
                if (err) return res.status(500).json({ error: err.message });
                const newUser = { id: this.lastID, nickname: defaultNick, phone: phone || null, wechat_openid: wechat_openid || null };
                req.session.userId = newUser.id;
                req.session.isVisitor = false;
                res.json({ success: true, user: newUser });
            });
        }
    });
});

// 登出
app.post('/api/auth/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

// 获取当前用户
app.get('/api/auth/me', async (req, res) => {
    if (!req.session.userId) return res.json({ user: null });
    db.get('SELECT id, nickname, avatar, bio, is_public_yarn FROM users WHERE id = ?', [req.session.userId], (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ user });
    });
});

// 需要登录的中间件
const requireLogin = (req, res, next) => {
    if (!req.session.userId) return res.status(401).json({ error: '请先登录' });
    next();
};

// 线材API
app.get('/api/yarns', requireLogin, (req, res) => {
    db.all('SELECT * FROM yarns WHERE user_id = ? ORDER BY id DESC', [req.session.userId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/yarns', requireLogin, (req, res) => {
    const { brand, material, color, color_image, thickness, total_amount, unit, threshold, is_favorite, purchase_price, purchase_link, purchase_date } = req.body;
    const remaining = total_amount;
    const sql = `INSERT INTO yarns (user_id, brand, material, color, color_image, thickness, total_amount, unit, remaining, threshold, is_favorite, purchase_price, purchase_link, purchase_date)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    db.run(sql, [req.session.userId, brand, material, color, color_image, thickness, total_amount, unit, remaining, threshold || (unit === 'g' ? 10 : 0.5), is_favorite || 0, purchase_price, purchase_link, purchase_date], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID });
    });
});

app.put('/api/yarns/:id', requireLogin, (req, res) => {
    const { brand, material, color, color_image, thickness, total_amount, unit, remaining, threshold, is_favorite, purchase_price, purchase_link, purchase_date } = req.body;
    const sql = `UPDATE yarns SET brand=?, material=?, color=?, color_image=?, thickness=?, total_amount=?, unit=?, remaining=?, threshold=?, is_favorite=?, purchase_price=?, purchase_link=?, purchase_date=? WHERE id=? AND user_id=?`;
    db.run(sql, [brand, material, color, color_image, thickness, total_amount, unit, remaining, threshold, is_favorite, purchase_price, purchase_link, purchase_date, req.params.id, req.session.userId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ changes: this.changes });
    });
});

app.delete('/api/yarns/:id', requireLogin, (req, res) => {
    db.run('DELETE FROM yarns WHERE id=? AND user_id=?', [req.params.id, req.session.userId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ deleted: this.changes });
    });
});

app.post('/api/yarns/:id/consume', requireLogin, (req, res) => {
    const { amount } = req.body;
    if (!amount || amount <= 0) return res.status(400).json({ error: '消耗量必须大于0' });
    db.get('SELECT remaining FROM yarns WHERE id=? AND user_id=?', [req.params.id, req.session.userId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: '线材不存在' });
        const newRemaining = row.remaining - amount;
        if (newRemaining < 0) return res.status(400).json({ error: '库存不足' });
        db.run('UPDATE yarns SET remaining=? WHERE id=?', [newRemaining, req.params.id], (err2) => {
            if (err2) return res.status(500).json({ error: err2.message });
            res.json({ success: true, newRemaining });
        });
    });
});

// 帖子相关
app.get('/api/posts', async (req, res) => {
    const { feed, category, difficulty, sort } = req.query;
    let sql = `SELECT posts.*, users.nickname, users.avatar,
               (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) as like_count,
               (SELECT COUNT(*) FROM favorites WHERE favorites.post_id = posts.id) as favorite_count,
               (SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id) as comment_count
               FROM posts JOIN users ON posts.user_id = users.id`;
    let conditions = [];
    let params = [];
    
    if (category && category !== 'all') {
        conditions.push('posts.category = ?');
        params.push(category);
    }
    if (difficulty && difficulty !== 'all') {
        conditions.push('posts.difficulty = ?');
        params.push(difficulty);
    }
    if (conditions.length) sql += ' WHERE ' + conditions.join(' AND ');
    
    if (feed === 'following' && req.session.userId) {
        sql = `SELECT posts.*, users.nickname, users.avatar,
               (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) as like_count,
               (SELECT COUNT(*) FROM favorites WHERE favorites.post_id = posts.id) as favorite_count,
               (SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id) as comment_count
               FROM posts JOIN users ON posts.user_id = users.id
               WHERE posts.user_id IN (SELECT followee_id FROM follows WHERE follower_id = ?)`;
        params = [req.session.userId];
    }
    
    if (sort === 'hot') sql += ' ORDER BY like_count DESC, favorite_count DESC';
    else if (sort === 'most_favorite') sql += ' ORDER BY favorite_count DESC';
    else sql += ' ORDER BY posts.created_at DESC';
    
    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        rows.forEach(row => {
            row.tags = row.tags ? JSON.parse(row.tags) : [];
            row.images = row.images ? JSON.parse(row.images) : [];
        });
        res.json(rows);
    });
});

app.get('/api/posts/:id', (req, res) => {
    const postId = req.params.id;
    db.get(`SELECT posts.*, users.nickname, users.avatar,
            (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) as like_count,
            (SELECT COUNT(*) FROM favorites WHERE favorites.post_id = posts.id) as favorite_count
            FROM posts JOIN users ON posts.user_id = users.id WHERE posts.id = ?`, [postId], (err, post) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!post) return res.status(404).json({ error: '帖子不存在' });
        post.tags = post.tags ? JSON.parse(post.tags) : [];
        post.images = post.images ? JSON.parse(post.images) : [];
        db.all(`SELECT yarns.*, post_yarn_usage.used_amount FROM post_yarn_usage
                JOIN yarns ON post_yarn_usage.yarn_id = yarns.id
                WHERE post_yarn_usage.post_id = ?`, [postId], (err2, yarns) => {
            if (err2) return res.status(500).json({ error: err2.message });
            post.used_yarns = yarns;
            db.all(`SELECT comments.*, users.nickname, users.avatar FROM comments
                    JOIN users ON comments.user_id = users.id
                    WHERE comments.post_id = ? ORDER BY comments.created_at ASC`, [postId], (err3, comments) => {
                if (err3) return res.status(500).json({ error: err3.message });
                const commentMap = new Map();
                const rootComments = [];
                comments.forEach(c => {
                    c.replies = [];
                    commentMap.set(c.id, c);
                });
                comments.forEach(c => {
                    if (c.parent_id === 0) rootComments.push(c);
                    else {
                        const parent = commentMap.get(c.parent_id);
                        if (parent) parent.replies.push(c);
                    }
                });
                post.comments = rootComments;
                res.json(post);
            });
        });
    });
});

app.post('/api/posts', requireLogin, upload.fields([{ name: 'images', maxCount: 9 }, { name: 'attachment', maxCount: 1 }]), (req, res) => {
    const { title, content, category, difficulty, tags, yarn_usage } = req.body;
    let imageUrls = [];
    if (req.files['images']) {
        imageUrls = req.files['images'].map(f => '/uploads/' + f.filename);
    }
    let attachmentUrl = null;
    if (req.files['attachment']) {
        attachmentUrl = '/uploads/' + req.files['attachment'][0].filename;
    }
    let tagsArray = tags ? (typeof tags === 'string' ? JSON.parse(tags) : tags) : [];
    const insertSql = `INSERT INTO posts (user_id, title, content, category, difficulty, tags, images, attachment)
                       VALUES (?,?,?,?,?,?,?,?)`;
    db.run(insertSql, [req.session.userId, title, content, category, difficulty, JSON.stringify(tagsArray), JSON.stringify(imageUrls), attachmentUrl], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        const postId = this.lastID;
        if (yarn_usage) {
            let usage = typeof yarn_usage === 'string' ? JSON.parse(yarn_usage) : yarn_usage;
            Promise.all(usage.map(item => {
                return new Promise((resolve, reject) => {
                    db.run(`INSERT INTO post_yarn_usage (post_id, yarn_id, used_amount) VALUES (?,?,?)`, [postId, item.yarn_id, item.amount], (err2) => {
                        if (err2) reject(err2);
                        else {
                            db.run(`UPDATE yarns SET remaining = remaining - ? WHERE id = ? AND user_id = ?`, [item.amount, item.yarn_id, req.session.userId], (err3) => {
                                if (err3) reject(err3);
                                else resolve();
                            });
                        }
                    });
                });
            })).then(() => {
                res.json({ id: postId });
            }).catch(err2 => {
                console.error(err2);
                res.status(500).json({ error: '关联线材失败' });
            });
        } else {
            res.json({ id: postId });
        }
    });
});

app.post('/api/posts/:id/like', requireLogin, (req, res) => {
    const postId = req.params.id;
    db.get('SELECT * FROM likes WHERE user_id=? AND post_id=?', [req.session.userId, postId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) {
            db.run('DELETE FROM likes WHERE user_id=? AND post_id=?', [req.session.userId, postId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                res.json({ liked: false });
            });
        } else {
            db.run('INSERT INTO likes (user_id, post_id) VALUES (?,?)', [req.session.userId, postId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                db.get('SELECT user_id FROM posts WHERE id=?', [postId], (err3, post) => {
                    if (!err3 && post && post.user_id !== req.session.userId) {
                        db.run(`INSERT INTO notifications (user_id, type, from_user_id, post_id) VALUES (?,?,?,?)`,
                            [post.user_id, 'like', req.session.userId, postId]);
                    }
                });
                res.json({ liked: true });
            });
        }
    });
});

app.post('/api/posts/:id/favorite', requireLogin, (req, res) => {
    const postId = req.params.id;
    db.get('SELECT * FROM favorites WHERE user_id=? AND post_id=?', [req.session.userId, postId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) {
            db.run('DELETE FROM favorites WHERE user_id=? AND post_id=?', [req.session.userId, postId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                res.json({ favorited: false });
            });
        } else {
            db.run('INSERT INTO favorites (user_id, post_id) VALUES (?,?)', [req.session.userId, postId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                db.get('SELECT user_id FROM posts WHERE id=?', [postId], (err3, post) => {
                    if (!err3 && post && post.user_id !== req.session.userId) {
                        db.run(`INSERT INTO notifications (user_id, type, from_user_id, post_id) VALUES (?,?,?,?)`,
                            [post.user_id, 'favorite', req.session.userId, postId]);
                    }
                });
                res.json({ favorited: true });
            });
        }
    });
});

app.post('/api/comments', requireLogin, (req, res) => {
    const { post_id, parent_id, content } = req.body;
    if (!content.trim()) return res.status(400).json({ error: '评论内容不能为空' });
    db.run(`INSERT INTO comments (post_id, user_id, parent_id, content) VALUES (?,?,?,?)`,
        [post_id, req.session.userId, parent_id || 0, content], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        const commentId = this.lastID;
        if (parent_id && parent_id !== 0) {
            db.get('SELECT user_id FROM comments WHERE id=?', [parent_id], (err2, parentComment) => {
                if (!err2 && parentComment && parentComment.user_id !== req.session.userId) {
                    db.run(`INSERT INTO notifications (user_id, type, from_user_id, post_id, comment_id) VALUES (?,?,?,?,?)`,
                        [parentComment.user_id, 'reply', req.session.userId, post_id, commentId]);
                }
            });
        } else {
            db.get('SELECT user_id FROM posts WHERE id=?', [post_id], (err2, post) => {
                if (!err2 && post && post.user_id !== req.session.userId) {
                    db.run(`INSERT INTO notifications (user_id, type, from_user_id, post_id, comment_id) VALUES (?,?,?,?,?)`,
                        [post.user_id, 'comment', req.session.userId, post_id, commentId]);
                }
            });
        }
        res.json({ id: commentId });
    });
});

app.get('/api/notifications', requireLogin, (req, res) => {
    const userId = req.session.userId;
    db.all(`SELECT n.*, from.nickname as from_nickname, from.avatar as from_avatar, posts.title as post_title
            FROM notifications n
            LEFT JOIN users from ON n.from_user_id = from.id
            LEFT JOIN posts ON n.post_id = posts.id
            WHERE n.user_id = ?
            AND NOT EXISTS (SELECT 1 FROM blocked_post_notifications b WHERE b.user_id = ? AND b.post_id = n.post_id)
            ORDER BY n.created_at DESC`, [userId, userId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/notifications/block/:postId', requireLogin, (req, res) => {
    const postId = req.params.postId;
    db.run(`INSERT OR IGNORE INTO blocked_post_notifications (user_id, post_id) VALUES (?,?)`, [req.session.userId, postId], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.delete('/api/notifications/block/:postId', requireLogin, (req, res) => {
    db.run(`DELETE FROM blocked_post_notifications WHERE user_id=? AND post_id=?`, [req.session.userId, req.params.postId], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.post('/api/users/:id/follow', requireLogin, (req, res) => {
    const followeeId = req.params.id;
    if (parseInt(followeeId) === req.session.userId) return res.status(400).json({ error: '不能关注自己' });
    db.get('SELECT * FROM follows WHERE follower_id=? AND followee_id=?', [req.session.userId, followeeId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (row) {
            db.run('DELETE FROM follows WHERE follower_id=? AND followee_id=?', [req.session.userId, followeeId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                res.json({ following: false });
            });
        } else {
            db.run('INSERT INTO follows (follower_id, followee_id) VALUES (?,?)', [req.session.userId, followeeId], (err2) => {
                if (err2) return res.status(500).json({ error: err2.message });
                res.json({ following: true });
            });
        }
    });
});

app.get('/api/users/:id', (req, res) => {
    const userId = req.params.id;
    db.get('SELECT id, nickname, avatar, bio, is_public_yarn FROM users WHERE id=?', [userId], (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!user) return res.status(404).json({ error: '用户不存在' });
        db.get('SELECT COUNT(*) as follow_count FROM follows WHERE follower_id=?', [userId], (err2, followRes) => {
            db.get('SELECT COUNT(*) as follower_count FROM follows WHERE followee_id=?', [userId], (err3, followerRes) => {
                let isFollowing = false;
                if (req.session.userId) {
                    db.get('SELECT 1 FROM follows WHERE follower_id=? AND followee_id=?', [req.session.userId, userId], (err4, row) => {
                        isFollowing = !!row;
                        user.is_following = isFollowing;
                        user.follow_count = followRes.follow_count;
                        user.follower_count = followerRes.follower_count;
                        res.json(user);
                    });
                } else {
                    user.is_following = false;
                    user.follow_count = followRes.follow_count;
                    user.follower_count = followerRes.follower_count;
                    res.json(user);
                }
            });
        });
    });
});

app.get('/api/users/:id/posts', (req, res) => {
    const userId = req.params.id;
    db.all(`SELECT posts.*, 
            (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) as like_count,
            (SELECT COUNT(*) FROM favorites WHERE favorites.post_id = posts.id) as favorite_count
            FROM posts WHERE user_id=? ORDER BY created_at DESC`, [userId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        rows.forEach(row => {
            row.tags = row.tags ? JSON.parse(row.tags) : [];
            row.images = row.images ? JSON.parse(row.images) : [];
        });
        res.json(rows);
    });
});

app.get('/api/users/:id/yarns', (req, res) => {
    const userId = req.params.id;
    const currentUserId = req.session.userId;
    if (currentUserId && parseInt(currentUserId) === parseInt(userId)) {
        db.all('SELECT * FROM yarns WHERE user_id=?', [userId], (err, rows) => res.json(rows));
    } else {
        db.get('SELECT is_public_yarn FROM users WHERE id=?', [userId], (err, user) => {
            if (err || !user || !user.is_public_yarn) return res.status(403).json({ error: '用户未公开线材库' });
            db.all('SELECT * FROM yarns WHERE user_id=?', [userId], (err2, rows) => res.json(rows));
        });
    }
});

app.get('/api/users/:id/following', (req, res) => {
    db.all(`SELECT users.* FROM follows JOIN users ON follows.followee_id = users.id WHERE follows.follower_id=?`, [req.params.id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.get('/api/users/:id/followers', (req, res) => {
    db.all(`SELECT users.* FROM follows JOIN users ON follows.follower_id = users.id WHERE follows.followee_id=?`, [req.params.id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 前端静态页面
if (!fs.existsSync(path.join(__dirname, 'public'))) {
    fs.mkdirSync(path.join(__dirname, 'public'));
}
const htmlContent = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=yes">
    <title>织友圈 - 钩织爱好者社区</title>
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #f5f7fb; color: #1f2937; }
        .container { max-width: 800px; margin: 0 auto; background: white; min-height: 100vh; box-shadow: 0 0 20px rgba(0,0,0,0.05); }
        .header { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: white; border-bottom: 1px solid #e5e7eb; position: sticky; top: 0; z-index: 10; background: rgba(255,255,255,0.95); backdrop-filter: blur(8px); }
        .logo { font-size: 20px; font-weight: 600; background: linear-gradient(135deg, #ec4899, #f97316); -webkit-background-clip: text; background-clip: text; color: transparent; }
        .nav-icons { display: flex; gap: 20px; align-items: center; }
        .icon-btn { background: none; border: none; font-size: 24px; cursor: pointer; position: relative; }
        .badge { position: absolute; top: -5px; right: -8px; background: #ef4444; color: white; font-size: 10px; padding: 2px 5px; border-radius: 10px; }
        .bottom-nav { position: fixed; bottom: 0; left: 0; right: 0; max-width: 800px; margin: 0 auto; background: white; display: flex; justify-content: space-around; padding: 8px 16px 12px; border-top: 1px solid #e5e7eb; z-index: 10; }
        .nav-item { text-align: center; flex: 1; cursor: pointer; color: #9ca3af; transition: 0.2s; }
        .nav-item.active { color: #ec4899; }
        .nav-icon { font-size: 24px; }
        .nav-label { font-size: 11px; margin-top: 4px; }
        .fab { position: fixed; bottom: 70px; right: 20px; background: #ec4899; width: 56px; height: 56px; border-radius: 28px; display: flex; align-items: center; justify-content: center; color: white; font-size: 28px; box-shadow: 0 4px 12px rgba(236,72,153,0.4); cursor: pointer; z-index: 20; transition: transform 0.2s; }
        .fab:hover { transform: scale(1.05); }
        .main-content { padding-bottom: 70px; }
        .page { display: none; padding: 16px; }
        .page.active { display: block; }
        .post-card, .yarn-card { background: white; border-radius: 16px; margin-bottom: 16px; padding: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); border: 1px solid #f0f0f0; }
        .post-header { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
        .avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: #e5e7eb; }
        .post-info { flex:1; }
        .post-name { font-weight: 600; }
        .post-time { font-size: 12px; color: #6b7280; }
        .post-category { font-size: 12px; background: #f3e8ff; padding: 2px 8px; border-radius: 20px; display: inline-block; }
        .post-images { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
        .post-images img { width: calc(33% - 6px); border-radius: 8px; object-fit: cover; max-height: 150px; }
        .post-actions { display: flex; gap: 24px; margin-top: 12px; padding-top: 12px; border-top: 1px solid #f0f0f0; }
        .action-btn { background: none; border: none; display: flex; align-items: center; gap: 6px; cursor: pointer; color: #6b7280; }
        .action-btn.active { color: #ec4899; }
        .form-group { margin-bottom: 16px; }
        label { display: block; font-weight: 500; margin-bottom: 6px; font-size: 14px; }
        input, textarea, select { width: 100%; padding: 10px; border: 1px solid #d1d5db; border-radius: 12px; font-size: 14px; }
        button { background: #ec4899; color: white; border: none; padding: 10px 20px; border-radius: 40px; font-weight: 600; cursor: pointer; }
        .btn-outline { background: white; border: 1px solid #ec4899; color: #ec4899; }
        .modal { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 100; }
        .modal-content { background: white; border-radius: 24px; padding: 24px; width: 90%; max-width: 400px; }
        .flex-row { display: flex; gap: 12px; align-items: center; }
        .tag { background: #f3f4f6; padding: 4px 12px; border-radius: 20px; font-size: 12px; }
        .comment-item { margin: 12px 0; padding-left: 12px; border-left: 2px solid #e5e7eb; }
        .reply { margin-left: 32px; font-size: 13px; background: #f9fafb; padding: 8px; border-radius: 12px; }
        .hidden { display: none; }
    </style>
</head>
<body>
<div class="container">
    <div class="header">
        <div class="logo">🧶 织友圈</div>
        <div class="nav-icons">
            <button class="icon-btn" id="notifBtn">🔔<span id="notifBadge" class="badge hidden">0</span></button>
        </div>
    </div>
    <div class="main-content" id="mainContent">
        <div id="homePage" class="page active"></div>
        <div id="discoverPage" class="page"></div>
        <div id="yarnPage" class="page"></div>
        <div id="profilePage" class="page"></div>
    </div>
    <div class="bottom-nav">
        <div class="nav-item" data-page="home"><div class="nav-icon">🏠</div><div class="nav-label">动态</div></div>
        <div class="nav-item" data-page="discover"><div class="nav-icon">🔍</div><div class="nav-label">发现</div></div>
        <div class="nav-item" data-page="yarn"><div class="nav-icon">📦</div><div class="nav-label">线材</div></div>
        <div class="nav-item" data-page="profile"><div class="nav-icon">👤</div><div class="nav-label">我的</div></div>
    </div>
    <div class="fab" id="fabBtn">+</div>
</div>
<script>
    let currentUser = null;
    let currentPage = 'home';
    async function api(url, options={}) {
        const res = await fetch(url, { credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...options });
        if (!res.ok) throw new Error(await res.text());
        return res.json();
    }
    async function checkLogin() {
        const data = await api('/api/auth/me');
        currentUser = data.user;
        if (!currentUser && !sessionStorage.getItem('visitor')) {
            await api('/api/visitor', { method: 'POST' });
        }
        updateUIForUser();
    }
    function updateUIForUser() {
        const yarnNav = document.querySelector('.nav-item[data-page="yarn"]');
        const profileNav = document.querySelector('.nav-item[data-page="profile"]');
        if (!currentUser) {
            yarnNav.style.opacity = '0.5';
            profileNav.style.opacity = '0.5';
        } else {
            yarnNav.style.opacity = '1';
            profileNav.style.opacity = '1';
        }
        if (currentPage === 'yarn' && !currentUser) showLoginModal();
        if (currentPage === 'profile' && !currentUser) showLoginModal();
        loadCurrentPage();
    }
    function showLoginModal(callback) {
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.innerHTML = \`
            <div class="modal-content">
                <h3>登录 / 注册</h3>
                <input type="text" id="loginPhone" placeholder="手机号" style="margin:10px 0">
                <input type="text" id="loginWechat" placeholder="微信OpenID (模拟)">
                <button id="loginBtn">登录/注册</button>
                <button id="guestBtn" class="btn-outline" style="margin-top:10px">继续游客浏览</button>
            </div>
        \`;
        document.body.appendChild(modal);
        document.getElementById('loginBtn').onclick = async () => {
            const phone = document.getElementById('loginPhone').value;
            const wechat = document.getElementById('loginWechat').value;
            const body = phone ? { phone } : (wechat ? { wechat_openid: wechat } : null);
            if (!body) return alert('请填写手机号或微信OpenID');
            const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'include' });
            const data = await res.json();
            if (data.success) {
                currentUser = data.user;
                modal.remove();
                updateUIForUser();
                if (callback) callback();
            } else alert('登录失败');
        };
        document.getElementById('guestBtn').onclick = () => {
            modal.remove();
            if (callback) callback();
        };
    }
    async function loadCurrentPage() {
        if (currentPage === 'home') await loadHomeFeed();
        if (currentPage === 'discover') await loadDiscoverFeed();
        if (currentPage === 'yarn' && currentUser) await loadYarns();
        if (currentPage === 'profile' && currentUser) await loadProfile();
        if (currentPage === 'yarn' && !currentUser) showLoginModal(() => loadCurrentPage());
        if (currentPage === 'profile' && !currentUser) showLoginModal(() => loadCurrentPage());
    }
    async function loadHomeFeed() {
        const url = currentUser ? '/api/posts?feed=following' : '/api/posts?feed=recommend';
        const posts = await api(url);
        renderPosts(posts, 'homePage');
    }
    async function loadDiscoverFeed(category='all', difficulty='all', sort='new') {
        let url = \`/api/posts?category=\${category}&difficulty=\${difficulty}&sort=\${sort}\`;
        const posts = await api(url);
        renderPosts(posts, 'discoverPage');
    }
    function renderPosts(posts, containerId) {
        const container = document.getElementById(containerId);
        if (!posts.length) { container.innerHTML = '<div style="text-align:center;padding:40px">暂无帖子，去发布第一个吧～</div>'; return; }
        container.innerHTML = posts.map(post => \`
            <div class="post-card" data-post-id="\${post.id}">
                <div class="post-header">
                    <img class="avatar" src="\${post.avatar || '/default-avatar.png'}" onerror="this.src='/default-avatar.png'">
                    <div class="post-info">
                        <div class="post-name">\${escapeHtml(post.nickname)}</div>
                        <div class="post-time">\${new Date(post.created_at).toLocaleString()}</div>
                    </div>
                    <span class="post-category">\${post.category}</span>
                </div>
                <div><strong>\${escapeHtml(post.title || '无标题')}</strong></div>
                <div style="margin:8px 0">\${escapeHtml(post.content?.substring(0,100))}</div>
                \${post.images?.length ? '<div class="post-images">' + post.images.map(img => \`<img src="\${img}" loading="lazy">\`).join('') + '</div>' : ''}
                <div class="post-actions">
                    <button class="action-btn like-btn" data-id="\${post.id}">❤️ \${post.like_count || 0}</button>
                    <button class="action-btn fav-btn" data-id="\${post.id}">⭐ \${post.favorite_count || 0}</button>
                    <button class="action-btn comment-btn" data-id="\${post.id}">💬 \${post.comment_count || 0}</button>
                </div>
            </div>
        \`).join('');
        document.querySelectorAll('.like-btn').forEach(btn => btn.onclick = () => handleLike(btn.dataset.id, btn));
        document.querySelectorAll('.fav-btn').forEach(btn => btn.onclick = () => handleFavorite(btn.dataset.id, btn));
        document.querySelectorAll('.comment-btn').forEach(btn => btn.onclick = () => showPostDetail(btn.dataset.id));
        document.querySelectorAll('.post-card').forEach(card => card.onclick = (e) => { if(e.target.classList.contains('action-btn')) return; showPostDetail(card.dataset.postId); });
    }
    async function handleLike(postId, btn) {
        if (!currentUser) return showLoginModal();
        const res = await api(\`/api/posts/\${postId}/like\`, { method: 'POST' });
        const liked = res.liked;
        const countSpan = btn.innerText.split(' ')[1];
        const newCount = liked ? parseInt(countSpan)+1 : parseInt(countSpan)-1;
        btn.innerText = \`❤️ \${newCount}\`;
        if(liked) btn.classList.add('active'); else btn.classList.remove('active');
    }
    async function handleFavorite(postId, btn) {
        if (!currentUser) return showLoginModal();
        const res = await api(\`/api/posts/\${postId}/favorite\`, { method: 'POST' });
        const favorited = res.favorited;
        const countSpan = btn.innerText.split(' ')[1];
        const newCount = favorited ? parseInt(countSpan)+1 : parseInt(countSpan)-1;
        btn.innerText = \`⭐ \${newCount}\`;
        if(favorited) btn.classList.add('active'); else btn.classList.remove('active');
    }
    async function showPostDetail(postId) {
        const post = await api(\`/api/posts/\${postId}\`);
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.innerHTML = \`
            <div class="modal-content" style="max-width:600px;max-height:80vh;overflow-y:auto">
                <h3>\${escapeHtml(post.title)}</h3>
                <div style="color:gray">\${post.nickname} · \${new Date(post.created_at).toLocaleString()}</div>
                <div style="margin:12px 0">\${escapeHtml(post.content)}</div>
                \${post.images?.length ? '<div class="post-images">'+post.images.map(img=>\`<img src="\${img}" style="width:100%;max-height:300px;object-fit:contain">\`).join('')+'</div>' : ''}
                \${post.attachment ? \`<a href="\${post.attachment}" target="_blank">📎 下载附件</a>\` : ''}
                <hr>
                <div id="commentsArea"></div>
                <textarea id="newComment" placeholder="写下你的评论..." rows="2" style="width:100%"></textarea>
                <button id="submitComment">发表评论</button>
                <button id="closeModal" class="btn-outline">关闭</button>
            </div>
        \`;
        document.body.appendChild(modal);
        const renderComments = () => {
            const area = document.getElementById('commentsArea');
            if(!post.comments) area.innerHTML = '暂无评论';
            else area.innerHTML = post.comments.map(c => \`
                <div class="comment-item">
                    <strong>\${c.nickname}</strong> <span style="font-size:12px">\${new Date(c.created_at).toLocaleString()}</span>
                    <div>\${escapeHtml(c.content)}</div>
                    <button class="reply-btn" data-id="\${c.id}" data-name="\${c.nickname}">回复</button>
                    \${c.replies?.map(r => \`<div class="reply"><strong>\${r.nickname}</strong> 回复 <strong>\${c.nickname}</strong>: \${escapeHtml(r.content)}</div>\`).join('')}
                </div>
            \`).join('');
            document.querySelectorAll('.reply-btn').forEach(btn => {
                btn.onclick = () => {
                    document.getElementById('newComment').value = \`@\${btn.dataset.name} \`;
                    document.getElementById('newComment').focus();
                    window.replyParentId = btn.dataset.id;
                };
            });
        };
        renderComments();
        document.getElementById('submitComment').onclick = async () => {
            if(!currentUser) return showLoginModal();
            const content = document.getElementById('newComment').value;
            if(!content.trim()) return;
            const parentId = window.replyParentId || 0;
            await api('/api/comments', { method: 'POST', body: JSON.stringify({ post_id: postId, parent_id: parentId, content }) });
            delete window.replyParentId;
            const newPost = await api(\`/api/posts/\${postId}\`);
            post.comments = newPost.comments;
            renderComments();
            document.getElementById('newComment').value = '';
        };
        document.getElementById('closeModal').onclick = () => modal.remove();
    }
    async function loadYarns() {
        const yarns = await api('/api/yarns');
        const container = document.getElementById('yarnPage');
        container.innerHTML = \`
            <button id="addYarnBtn" style="margin-bottom:16px">+ 添加线材</button>
            <div id="yarnList"></div>
        \`;
        const listDiv = document.getElementById('yarnList');
        if(yarns.length===0) listDiv.innerHTML = '暂无线材，点击上方添加';
        else listDiv.innerHTML = yarns.map(y => \`
            <div class="yarn-card">
                <div><strong>\${y.brand || '无品牌'}</strong> - \${y.material || '材质'}</div>
                <div>颜色: \${y.color} | 粗细: \${y.thickness}</div>
                <div>剩余: \${y.remaining}\${y.unit} / 总量: \${y.total_amount}\${y.unit}</div>
                <button class="consumeBtn" data-id="\${y.id}" data-unit="\${y.unit}">消耗</button>
                <button class="deleteYarnBtn" data-id="\${y.id}">删除</button>
            </div>
        \`).join('');
        document.getElementById('addYarnBtn').onclick = () => showAddYarnModal();
        document.querySelectorAll('.consumeBtn').forEach(btn => btn.onclick = async () => {
            const id = btn.dataset.id;
            const amount = prompt(\`消耗多少\${btn.dataset.unit}?\`);
            if(amount && !isNaN(amount)) {
                await api(\`/api/yarns/\${id}/consume\`, { method: 'POST', body: JSON.stringify({ amount: parseFloat(amount) }) });
                loadYarns();
            }
        });
        document.querySelectorAll('.deleteYarnBtn').forEach(btn => btn.onclick = async () => {
            if(confirm('删除线材？')) {
                await api(\`/api/yarns/\${btn.dataset.id}\`, { method: 'DELETE' });
                loadYarns();
            }
        });
    }
    function showAddYarnModal() {
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.innerHTML = \`
            <div class="modal-content">
                <h3>添加线材</h3>
                <input id="brand" placeholder="品牌"><br>
                <input id="material" placeholder="材质"><br>
                <input id="color" placeholder="颜色"><br>
                <input id="thickness" placeholder="粗细"><br>
                <input id="total" type="number" placeholder="总量"><br>
                <select id="unit"><option value="g">克</option><option value="团">团</option></select><br>
                <button id="saveYarn">保存</button>
                <button id="cancelYarn" class="btn-outline">取消</button>
            </div>
        \`;
        document.body.appendChild(modal);
        document.getElementById('saveYarn').onclick = async () => {
            const data = {
                brand: document.getElementById('brand').value,
                material: document.getElementById('material').value,
                color: document.getElementById('color').value,
                thickness: document.getElementById('thickness').value,
                total_amount: parseFloat(document.getElementById('total').value),
                unit: document.getElementById('unit').value,
                threshold: document.getElementById('unit').value === 'g' ? 10 : 0.5
            };
            await api('/api/yarns', { method: 'POST', body: JSON.stringify(data) });
            modal.remove();
            loadYarns();
        };
        document.getElementById('cancelYarn').onclick = () => modal.remove();
    }
    async function loadProfile() {
        if(!currentUser) return;
        const userInfo = await api(\`/api/users/\${currentUser.id}\`);
        const myPosts = await api(\`/api/users/\${currentUser.id}/posts\`);
        const container = document.getElementById('profilePage');
        container.innerHTML = \`
            <div style="text-align:center;padding:16px">
                <img class="avatar" style="width:80px;height:80px" src="\${currentUser.avatar || '/default-avatar.png'}">
                <h3>\${currentUser.nickname}</h3>
                <p>关注 \${userInfo.follow_count} · 粉丝 \${userInfo.follower_count}</p>
                <button id="logoutBtn">退出登录</button>
            </div>
            <h4>我的帖子</h4>
            <div id="myPostsList"></div>
        \`;
        const postsDiv = document.getElementById('myPostsList');
        if(myPosts.length===0) postsDiv.innerHTML = '暂无帖子';
        else postsDiv.innerHTML = myPosts.map(p => \`<div class="post-card">\${p.title || '无标题'}</div>\`).join('');
        document.getElementById('logoutBtn').onclick = async () => {
            await api('/api/auth/logout', { method: 'POST' });
            location.reload();
        };
    }
    function escapeHtml(str) { if(!str) return ''; return str.replace(/[&<>]/g, function(m){if(m==='&') return '&amp;'; if(m==='<') return '&lt;'; if(m==='>') return '&gt;'; return m;}); }
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            const page = item.dataset.page;
            currentPage = page;
            document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
            document.getElementById(page+'Page').classList.add('active');
            document.querySelectorAll('.nav-item').forEach(nav => nav.classList.remove('active'));
            item.classList.add('active');
            loadCurrentPage();
        });
    });
    document.getElementById('fabBtn').onclick = () => {
        if(!currentUser) return showLoginModal();
        const modal = document.createElement('div');
        modal.className = 'modal';
        modal.innerHTML = \`
            <div class="modal-content" style="max-width:500px">
                <h3>发布新帖子</h3>
                <input id="postTitle" placeholder="标题"><br>
                <textarea id="postContent" placeholder="内容" rows="4"></textarea>
                <select id="postCategory"><option>图解分享</option><option>成品展示</option><option>技巧问答</option><option>材料评测</option></select>
                <input id="postTags" placeholder="标签，用逗号分隔"><br>
                <button id="publishPost">发布</button>
                <button id="cancelPost" class="btn-outline">取消</button>
            </div>
        \`;
        document.body.appendChild(modal);
        document.getElementById('publishPost').onclick = async () => {
            const formData = new FormData();
            formData.append('title', document.getElementById('postTitle').value);
            formData.append('content', document.getElementById('postContent').value);
            formData.append('category', document.getElementById('postCategory').value);
            const tags = document.getElementById('postTags').value.split(',').map(t=>t.trim());
            formData.append('tags', JSON.stringify(tags));
            const res = await fetch('/api/posts', { method: 'POST', body: formData, credentials: 'include' });
            if(res.ok) { modal.remove(); alert('发布成功'); loadCurrentPage(); }
            else alert('发布失败');
        };
        document.getElementById('cancelPost').onclick = () => modal.remove();
    };
    checkLogin();
</script>
</body>
</html>`;
fs.writeFileSync(path.join(__dirname, 'public', 'index.html'), htmlContent);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`服务器运行在 http://localhost:${PORT}`);
});