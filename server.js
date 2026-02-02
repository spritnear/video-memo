const express = require('express');
const https = require('https');
const http = require('http');
const path = require('path');
const { URL } = require('url');

let ytdl;
try {
  ytdl = require('@distube/ytdl-core');
} catch (e) {
  console.log('ytdl-core not available');
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// 動画IDを抽出
function extractVideoInfo(url) {
  let match;

  match = url.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
  if (match) return { type: 'yt', id: match[1] };

  match = url.match(/youtube\.com\/watch\?.*v=([a-zA-Z0-9_-]{11})/);
  if (match) return { type: 'yt', id: match[1] };

  match = url.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/);
  if (match) return { type: 'yt', id: match[1] };

  match = url.match(/youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/);
  if (match) return { type: 'yt', id: match[1] };

  match = url.match(/vimeo\.com\/(\d+)/);
  if (match) return { type: 'vimeo', id: match[1] };

  match = url.match(/nicovideo\.jp\/watch\/([a-z]{2}\d+)/);
  if (match) return { type: 'nico', id: match[1] };

  return null;
}

// 画像プロキシ
app.get('/proxy/image', async (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).send('URL required');
  }

  try {
    const parsed = new URL(targetUrl);
    const protocol = parsed.protocol === 'https:' ? https : http;

    const proxyReq = protocol.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    }, (proxyRes) => {
      res.set('Content-Type', proxyRes.headers['content-type'] || 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=3600');
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      res.status(500).send('Proxy error');
    });
  } catch (err) {
    res.status(400).send('Invalid URL');
  }
});

// 動画情報取得API
app.get('/api/info/:id', async (req, res) => {
  const { id } = req.params;

  if (!ytdl) {
    return res.status(500).json({ error: 'ytdl not available' });
  }

  try {
    const url = `https://www.youtube.com/watch?v=${id}`;
    const info = await ytdl.getInfo(url);

    res.json({
      title: info.videoDetails.title,
      duration: info.videoDetails.lengthSeconds,
      thumbnail: info.videoDetails.thumbnails[0]?.url || ''
    });
  } catch (err) {
    console.error('Info error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 動画ストリームプロキシ
app.get('/stream/:id', async (req, res) => {
  const { id } = req.params;

  if (!ytdl) {
    return res.status(500).send('Stream not available');
  }

  try {
    const url = `https://www.youtube.com/watch?v=${id}`;
    const info = await ytdl.getInfo(url);

    // 音声付き動画フォーマットを優先
    const format = ytdl.chooseFormat(info.formats, {
      quality: 'highest',
      filter: 'audioandvideo'
    });

    if (!format) {
      return res.status(404).send('No suitable format found');
    }

    res.set('Content-Type', format.mimeType?.split(';')[0] || 'video/mp4');

    const range = req.headers.range;
    if (range && format.contentLength) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : parseInt(format.contentLength) - 1;
      const chunkSize = end - start + 1;

      res.status(206);
      res.set({
        'Content-Range': `bytes ${start}-${end}/${format.contentLength}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize
      });

      ytdl(url, { format, range: { start, end } }).pipe(res);
    } else {
      if (format.contentLength) {
        res.set('Content-Length', format.contentLength);
      }
      ytdl(url, { format }).pipe(res);
    }
  } catch (err) {
    console.error('Stream error:', err.message);
    res.status(500).send('Stream error: ' + err.message);
  }
});

// 音声ストリームプロキシ（動画と音声が別の場合）
app.get('/audio/:id', async (req, res) => {
  const { id } = req.params;

  if (!ytdl) {
    return res.status(500).send('Audio not available');
  }

  try {
    const url = `https://www.youtube.com/watch?v=${id}`;

    res.set('Content-Type', 'audio/webm');
    ytdl(url, {
      quality: 'highestaudio',
      filter: 'audioonly'
    }).pipe(res);
  } catch (err) {
    console.error('Audio error:', err.message);
    res.status(500).send('Audio error');
  }
});

// プレイヤーページ
app.get('/player/:id', (req, res) => {
  const { id } = req.params;

  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>再生中</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #000; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    .player-wrap { width: 100%; max-width: 100%; }
    video { width: 100%; max-height: 100vh; background: #000; }
    .loading { color: #fff; text-align: center; padding: 40px; font-family: sans-serif; }
    .error { color: #f66; }
  </style>
</head>
<body>
  <div class="player-wrap">
    <div id="loading" class="loading">読み込み中...</div>
    <video id="video" controls style="display:none;">
      <source src="/stream/${id}" type="video/mp4">
    </video>
  </div>
  <script>
    const video = document.getElementById('video');
    const loading = document.getElementById('loading');
    
    video.addEventListener('loadeddata', function() {
      loading.style.display = 'none';
      video.style.display = 'block';
    });
    
    video.addEventListener('error', function() {
      loading.innerHTML = '<span class="error">読み込みに失敗しました</span>';
    });
    
    video.load();
  </script>
</body>
</html>`;

  res.type('html').send(html);
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`サーバー起動: http://localhost:${PORT}`);
});
