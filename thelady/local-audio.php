<?php
function localAudioError($status, $message) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode(['error' => $message]);
    exit;
}

$host = $_SERVER['HTTP_HOST'] ?? '';
$origin = 'http://' . $host;
if (PHP_SAPI !== 'cli-server' ||
    !in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
    !in_array(strtolower($_SERVER['SERVER_NAME'] ?? ''), ['127.0.0.1', 'localhost', '::1', '[::1]'], true) ||
    !preg_match('/\A(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]+)\z/i', $host, $matches) ||
    (int)$matches[1] !== (int)($_SERVER['SERVER_PORT'] ?? 0) ||
    isset($_SERVER['HTTP_FORWARDED']) || isset($_SERVER['HTTP_X_FORWARDED_FOR']) ||
    isset($_SERVER['HTTP_X_REAL_IP']) ||
    ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? '') !== 'same-origin' ||
    (isset($_SERVER['HTTP_ORIGIN']) && $_SERVER['HTTP_ORIGIN'] !== $origin)) {
    localAudioError(403, 'Local audio is available only to the same-origin localhost player.');
}

$home = realpath(getenv('HOME') ?: '');
if ($home === false || !is_dir($home)) {
    localAudioError(500, 'The PHP server cannot find its home folder.');
}
$homePrefix = rtrim($home, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
$types = [
    'mp3' => 'audio/mpeg', 'wav' => 'audio/wav', 'ogg' => 'audio/ogg',
    'oga' => 'audio/ogg', 'm4a' => 'audio/mp4', 'aac' => 'audio/aac',
    'flac' => 'audio/flac', 'webm' => 'audio/webm'
];
$playlistTypes = [
    'csv' => 'text/plain; charset=utf-8', 'm3u' => 'text/plain; charset=utf-8',
    'm3u8' => 'text/plain; charset=utf-8', 'pls' => 'text/plain; charset=utf-8',
    'xspf' => 'application/xspf+xml'
];

session_name('lady_local_audio');
session_set_cookie_params(['httponly' => true, 'samesite' => 'Strict']);
if (!session_start()) localAudioError(500, 'Could not open the local audio session.');

function selectedFolder($id) {
    if (!is_string($id) || !preg_match('/\A[a-f0-9]{32}\z/', $id)) {
        localAudioError(400, 'Invalid selected folder.');
    }
    $folder = $_SESSION['audioFolders'][$id] ?? null;
    if (!is_string($folder) || realpath($folder) !== $folder || !is_dir($folder) || !is_readable($folder)) {
        localAudioError(404, 'The selected folder is no longer available.');
    }
    return $folder;
}

function selectedAudioPath($value, $homePrefix, $types) {
    if (is_string($value)) return resolveAudioPath($value, $homePrefix, $types);
    if (!is_array($value) || !isset($value['path']) || !is_string($value['path']) ||
        realpath($value['path']) !== $value['path'] || !is_file($value['path']) ||
        !is_readable($value['path']) ||
        !isset($types[strtolower(pathinfo($value['path'], PATHINFO_EXTENSION))])) {
        localAudioError(404, 'The selected audio file is no longer available.');
    }
    return $value['path'];
}

function resolveAudioPath($relative, $homePrefix, $types) {
    if (!is_string($relative) || $relative === '' || strlen($relative) > 4096 ||
        str_contains($relative, "\0") || str_starts_with($relative, '/') ||
        preg_match('~(?:\A|/)\.{1,2}(?:/|\z)~', $relative)) {
        localAudioError(400, 'Invalid home-relative audio path.');
    }
    $resolved = realpath($homePrefix . $relative);
    if ($resolved === false || !str_starts_with($resolved, $homePrefix) ||
        !is_file($resolved) || !is_readable($resolved) ||
        !isset($types[strtolower(pathinfo($resolved, PATHINFO_EXTENSION))])) {
        localAudioError(404, 'The selected audio file is not available in the home folder.');
    }
    return $resolved;
}

function openAudioLinks($home) {
    $dir = $home . '/.local/share/thelady';
    if (!is_dir($dir) && !mkdir($dir, 0700, true) && !is_dir($dir)) {
        localAudioError(500, 'Could not create the local audio link folder.');
    }
    $lock = fopen($dir . '/local-audio-links.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        localAudioError(500, 'Could not open local audio links.');
    }
    if (!chmod($dir . '/local-audio-links.lock', 0600)) {
        localAudioError(500, 'Could not protect local audio links.');
    }
    $path = $dir . '/local-audio-links.json';
    $contents = is_file($path) ? file_get_contents($path) : '';
    if ($contents === false) localAudioError(500, 'Could not read local audio links.');
    $links = $contents === '' ? [] : json_decode($contents, true);
    if (!is_array($links)) localAudioError(500, 'Local audio links are invalid.');
    return [$lock, $links, $path];
}

header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
$method = $_SERVER['REQUEST_METHOD'] ?? '';
if ($method === 'POST') {
    if (($_SERVER['HTTP_ORIGIN'] ?? '') !== $origin ||
        ($_SERVER['HTTP_X_LADY_LOCAL_AUDIO'] ?? '') !== '1') {
        localAudioError(403, 'Invalid local file picker request.');
    }
    $input = json_decode(file_get_contents('php://input'), true);
    if (!is_array($input)) localAudioError(400, 'Invalid local file picker request.');
    $action = $input['action'] ?? 'file';
    if ($action === 'export-paths') {
        $folder = selectedFolder($input['folderId'] ?? null);
        $items = $input['items'] ?? null;
        if (!is_array($items) || count($items) > 10000) localAudioError(400, 'Invalid audio path list.');
        [$lock, $links] = openAudioLinks($home);
        $paths = [];
        $prefix = rtrim($folder, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
        foreach ($items as $item) {
            if (!is_array($item) || count($item) !== 1) localAudioError(400, 'Invalid audio path.');
            if (isset($item['id']) && is_string($item['id']) && preg_match('/\A[a-f0-9]{32}\z/', $item['id'])) {
                if (!array_key_exists($item['id'], $links)) localAudioError(404, 'A saved audio link is no longer known.');
                $path = selectedAudioPath($links[$item['id']], $homePrefix, $types);
            } elseif (isset($item['path']) && is_string($item['path']) &&
                str_starts_with($item['path'], '/') && strlen($item['path']) <= 4096 && !str_contains($item['path'], "\0")) {
                $path = realpath($item['path']);
                if ($path === false || !str_starts_with($path, $prefix)) {
                    $paths[] = null;
                    continue;
                }
                if (!is_file($path) || !is_readable($path) || !isset($types[strtolower(pathinfo($path, PATHINFO_EXTENSION))])) {
                    localAudioError(404, 'A selected library audio file is unavailable.');
                }
            } else {
                localAudioError(400, 'Invalid audio path.');
            }
            $paths[] = str_starts_with($path, $prefix) ? substr($path, strlen($prefix)) : null;
        }
        flock($lock, LOCK_UN);
        fclose($lock);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['paths' => $paths]);
        exit;
    }
    if ($action !== 'folder' && $action !== 'file') localAudioError(400, 'Invalid local file picker action.');
    if (PHP_OS_FAMILY !== 'Linux' || !function_exists('proc_open')) {
        localAudioError(500, 'The local audio picker requires Linux, Zenity, and PHP proc_open.');
    }
    $start = isset($input['folderId']) ? selectedFolder($input['folderId']) : __DIR__;
    $command = ['zenity', '--file-selection',
        $action === 'folder' ? '--title=Choose an audio folder' : '--title=Choose an audio file or playlist',
        '--filename=' . rtrim($start, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR];
    if ($action === 'folder') {
        $command[] = '--directory';
    } else {
        $command[] = '--file-filter=Audio and playlists | *.mp3 *.MP3 *.wav *.WAV *.ogg *.OGG *.oga *.OGA *.m4a *.M4A *.aac *.AAC *.flac *.FLAC *.webm *.WEBM *.csv *.CSV *.m3u *.M3U *.m3u8 *.M3U8 *.pls *.PLS *.xspf *.XSPF';
    }
    $process = proc_open($command, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($process)) localAudioError(500, 'Could not start the Zenity file picker.');
    fclose($pipes[0]);
    $selected = stream_get_contents($pipes[1]);
    $errors = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $exitCode = proc_close($process);
    if ($exitCode === 1 && trim($errors) === '') {
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['cancelled' => true]);
        exit;
    }
    if ($exitCode !== 0 || !is_string($selected) || !str_ends_with($selected, "\n")) {
        error_log('Local audio picker failed: ' . trim($errors));
        localAudioError(500, 'Could not open the Zenity file picker. Check that Zenity and a desktop session are available.');
    }
    $selected = substr($selected, 0, -1);
    $resolved = realpath($selected);
    if ($resolved === false || !is_readable($resolved)) localAudioError(404, 'The selected item is not available.');
    if ($action === 'folder') {
        if (!is_dir($resolved)) localAudioError(400, 'The selected item is not a folder.');
        $folderId = bin2hex(random_bytes(16));
        $_SESSION['audioFolders'][$folderId] = $resolved;
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            'folderId' => $folderId,
            'folder' => basename($resolved),
            'libraryKey' => hash('sha256', $resolved)
        ]);
        exit;
    }
    if (!is_file($resolved)) localAudioError(400, 'The selected item is not a file.');
    if (($input['withinFolder'] ?? false) === true &&
        (!isset($input['folderId']) || !str_starts_with($resolved, rtrim($start, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR))) {
        localAudioError(400, 'Choose a file inside the selected music library.');
    }
    $extension = strtolower(pathinfo($resolved, PATHINFO_EXTENSION));
    if (isset($playlistTypes[$extension])) {
        if (filesize($resolved) > 10 * 1024 * 1024) localAudioError(413, 'The selected playlist is too large.');
        $content = file_get_contents($resolved);
        if ($content === false) localAudioError(500, 'Could not read the selected playlist.');
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['kind' => 'playlist', 'name' => basename($resolved), 'content' => $content]);
        exit;
    }
    if (!isset($types[$extension])) localAudioError(400, 'The selected file is not a supported audio file or playlist.');
    $value = str_starts_with($resolved, $homePrefix)
        ? substr($resolved, strlen($homePrefix)) : ['path' => $resolved];
    [$lock, $links, $linksPath] = openAudioLinks($home);
    $id = array_search($value, $links, true);
    if ($id === false) {
        $id = bin2hex(random_bytes(16));
        $links[$id] = $value;
        $json = json_encode($links);
        if ($json === false) localAudioError(500, 'Could not encode the local audio link.');
        $temporary = tempnam(dirname($linksPath), 'audio-');
        if ($temporary === false) {
            localAudioError(500, 'Could not save the local audio link.');
        }
        if (!chmod($temporary, 0600) || file_put_contents($temporary, $json) !== strlen($json) ||
            !rename($temporary, $linksPath)) {
            unlink($temporary);
            localAudioError(500, 'Could not save the local audio link.');
        }
    }
    flock($lock, LOCK_UN);
    fclose($lock);
    $startPrefix = rtrim($start, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
    $displayPath = basename(dirname($resolved)) . '/' . basename($resolved);
    if (str_starts_with($resolved, $startPrefix)) {
        $relativePath = substr($resolved, strlen($startPrefix));
        $folderName = basename($start);
        $displayPath = $folderName !== '' ? $folderName . '/' . $relativePath : '/' . $relativePath;
    }
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['id' => $id, 'name' => basename($resolved), 'folder' => basename(dirname($resolved)), 'displayPath' => $displayPath]);
    exit;
}

if ($method !== 'GET' && $method !== 'HEAD') localAudioError(405, 'Unsupported request.');
if (isset($_GET['folder'])) {
    $folder = selectedFolder($_GET['folder']);
    $relative = $_GET['path'] ?? '';
    if (!is_string($relative) || $relative === '' || strlen($relative) > 4096 ||
        str_contains($relative, "\0") || str_starts_with($relative, '/') ||
        preg_match('~(?:\A|/)\.{1,2}(?:/|\z)~', $relative)) {
        localAudioError(400, 'Invalid selected-folder path.');
    }
    $path = realpath(rtrim($folder, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $relative);
    if ($path === false || !str_starts_with($path, rtrim($folder, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR) ||
        !is_file($path) || !is_readable($path)) localAudioError(404, 'File not found in the selected folder.');
} else {
    $id = $_GET['id'] ?? '';
    if (!is_string($id) || !preg_match('/\A[a-f0-9]{32}\z/', $id)) {
        localAudioError(400, 'Invalid local audio link.');
    }
    [$linksFile, $links] = openAudioLinks($home);
    $value = $links[$id] ?? null;
    flock($linksFile, LOCK_UN);
    fclose($linksFile);
    if ($value === null) localAudioError(404, 'This local audio link is not known on this computer.');
    $path = selectedAudioPath($value, $homePrefix, $types);
}
$extension = strtolower(pathinfo($path, PATHINFO_EXTENSION));
$contentTypes = $types + $playlistTypes;
if (!isset($contentTypes[$extension])) localAudioError(404, 'Unsupported selected file type.');
session_write_close();
$file = fopen($path, 'rb');
if ($file === false) localAudioError(500, 'Could not open the audio file.');
$stat = fstat($file);
if ($stat === false) localAudioError(500, 'Could not read the audio file size.');
$size = $stat['size'];
$start = 0;
$end = $size - 1;
if (isset($_SERVER['HTTP_RANGE'])) {
    $range = $_SERVER['HTTP_RANGE'];
    if (!preg_match('/\Abytes=(\d*)-(\d*)\z/', $range, $parts) ||
        ($parts[1] === '' && $parts[2] === '') ||
        strlen($parts[1]) > 18 || strlen($parts[2]) > 18 || $size === 0) {
        header("Content-Range: bytes */$size");
        localAudioError(416, 'Invalid audio byte range.');
    }
    if ($parts[1] === '') {
        $length = (int)$parts[2];
        if ($length === 0) {
            header("Content-Range: bytes */$size");
            localAudioError(416, 'Invalid audio byte range.');
        }
        $start = max(0, $size - $length);
    } else {
        $start = (int)$parts[1];
        if ($parts[2] !== '') $end = min($end, (int)$parts[2]);
    }
    if ($start >= $size || $start > $end) {
        header("Content-Range: bytes */$size");
        localAudioError(416, 'Invalid audio byte range.');
    }
    http_response_code(206);
    header("Content-Range: bytes $start-$end/$size");
}
header('Content-Type: ' . $contentTypes[$extension]);
header('Accept-Ranges: bytes');
header('Content-Length: ' . max(0, $end - $start + 1));
if ($method === 'GET') {
    if (fseek($file, $start) !== 0) {
        error_log('Could not seek local audio file.');
        exit;
    }
    $remaining = $end - $start + 1;
    while ($remaining > 0 && !feof($file) && !connection_aborted()) {
        $data = fread($file, min(65536, $remaining));
        if ($data === false || $data === '') {
            error_log('Could not finish reading local audio file.');
            break;
        }
        echo $data;
        $remaining -= strlen($data);
    }
}
fclose($file);
