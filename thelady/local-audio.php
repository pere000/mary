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
    if (PHP_OS_FAMILY !== 'Linux' || !function_exists('proc_open')) {
        localAudioError(500, 'The local audio picker requires Linux, Zenity, and PHP proc_open.');
    }
    $command = [
        'zenity', '--file-selection', '--title=Choose an audio file from your home folder',
        '--filename=' . $homePrefix,
        '--file-filter=Audio files | *.mp3 *.MP3 *.wav *.WAV *.ogg *.OGG *.oga *.OGA *.m4a *.M4A *.aac *.AAC *.flac *.FLAC *.webm *.WEBM'
    ];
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
    if ($resolved === false || !str_starts_with($resolved, $homePrefix)) {
        localAudioError(403, 'Choose an audio file inside your home folder.');
    }
    $relative = substr($resolved, strlen($homePrefix));
    resolveAudioPath($relative, $homePrefix, $types);
    [$lock, $links, $linksPath] = openAudioLinks($home);
    $id = array_search($relative, $links, true);
    if ($id === false) {
        $id = bin2hex(random_bytes(16));
        $links[$id] = $relative;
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
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['id' => $id, 'name' => basename($resolved)]);
    exit;
}

if ($method !== 'GET' && $method !== 'HEAD') localAudioError(405, 'Unsupported request.');
$id = $_GET['id'] ?? '';
if (!is_string($id) || !preg_match('/\A[a-f0-9]{32}\z/', $id)) {
    localAudioError(400, 'Invalid local audio link.');
}
[$linksFile, $links] = openAudioLinks($home);
$relative = $links[$id] ?? null;
flock($linksFile, LOCK_UN);
fclose($linksFile);
if (!is_string($relative)) localAudioError(404, 'This local audio link is not known on this computer.');
$path = resolveAudioPath($relative, $homePrefix, $types);
$extension = strtolower(pathinfo($path, PATHINFO_EXTENSION));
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
header('Content-Type: ' . $types[$extension]);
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
