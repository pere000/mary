<?php
/*
 * Local-only FFmpeg recording. This endpoint requires PHP's built-in server;
 * the separate CLI worker keeps that single-threaded server responsive.
 */
const RECORD_PREFIX = 'lady-radio-';

function respond($code, $data) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data);
    exit;
}

function writeState($path, $state) {
    $json = json_encode($state);
    if ($json === false || file_put_contents($path, $json, LOCK_EX) === false) {
        throw new RuntimeException('Cannot write recording status.');
    }
}

function readState($path) {
    $file = fopen($path, 'rb');
    if ($file === false) {
        throw new RuntimeException('Recording not found.');
    }
    if (!flock($file, LOCK_SH)) {
        fclose($file);
        throw new RuntimeException('Cannot read recording status.');
    }
    $data = stream_get_contents($file);
    flock($file, LOCK_UN);
    fclose($file);
    $state = json_decode($data, true);
    if (!is_array($state)) {
        throw new RuntimeException('Invalid recording status.');
    }
    return $state;
}

function statePath($id) {
    return sys_get_temp_dir() . DIRECTORY_SEPARATOR . RECORD_PREFIX . $id . '.json';
}

if (PHP_SAPI === 'cli') {
    if ($argc !== 3 || $argv[1] !== '--worker' || !preg_match('/\A[a-f0-9]{64}\z/', $argv[2])) {
        fwrite(STDERR, "Invalid worker request.\n");
        exit(1);
    }
    $path = statePath($argv[2]);
    $stopPath = $path . '.stop';
    $logPath = $path . '.log';
    try {
        $state = readState($path);
        $output = __DIR__ . DIRECTORY_SEPARATOR . $state['filename'];
        $command = [
            'ffmpeg', '-hide_banner', '-loglevel', 'error', '-n',
            '-protocol_whitelist', 'http,https,tcp,tls,crypto',
            '-i', $state['url'], '-vn', '-codec:a', 'libmp3lame',
            '-b:a', '128k', $output
        ];
        $previousMask = umask(0077);
        $process = proc_open($command, [
            0 => ['pipe', 'r'],
            1 => ['file', PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null', 'w'],
            2 => ['file', $logPath, 'w']
        ], $pipes, __DIR__, null, ['bypass_shell' => true]);
        umask($previousMask);
        if (!is_resource($process)) {
            throw new RuntimeException('Could not start FFmpeg. Check that it is installed and available on PATH.');
        }
        $state['status'] = 'recording';
        writeState($path, $state);
        $errors = '';
        $stopping = false;
        $stopTime = null;
        do {
            $status = proc_get_status($process);
            if (!$status['running']) {
                break;
            }
            if (!$stopping && is_file($stopPath)) {
                $stopping = true;
                $stopTime = microtime(true);
                fwrite($pipes[0], "q\n");
                fflush($pipes[0]);
            }
            clearstatcache(true, $path);
            if (!$stopping && time() - filemtime($path) > 180) {
                $stopping = true;
                $stopTime = microtime(true);
                fwrite($pipes[0], "q\n");
                fflush($pipes[0]);
            }
            if ($stopping && microtime(true) - $stopTime > 15) {
                proc_terminate($process);
                $errors .= "\nFFmpeg did not stop in time.";
                break;
            }
            usleep(200000);
        } while (true);
        fclose($pipes[0]);
        $closeCode = proc_close($process);
        $log = fopen($logPath, 'rb');
        if ($log !== false) {
            fseek($log, 0, SEEK_END);
            fseek($log, max(0, ftell($log) - 8192));
            $errors .= stream_get_contents($log);
            fclose($log);
            unlink($logPath);
        }
        $exitCode = $status['exitcode'] >= 0 ? $status['exitcode'] : $closeCode;
        if ($exitCode !== 0 || !is_file($output) || filesize($output) === 0) {
            throw new RuntimeException('FFmpeg failed: ' . (trim($errors) ?: "exit code $exitCode"));
        }
        $state['status'] = 'saved';
        unset($state['url']);
        writeState($path, $state);
        if (is_file($stopPath)) unlink($stopPath);
    } catch (Throwable $error) {
        if (isset($process) && is_resource($process)) {
            if (isset($pipes[0]) && is_resource($pipes[0])) fclose($pipes[0]);
            proc_terminate($process);
            proc_close($process);
        }
        error_log('Local radio recording failed: ' . $error->getMessage());
        $state = isset($state) && is_array($state) ? $state : [];
        unset($state['url']);
        $state['status'] = 'error';
        $state['error'] = $error->getMessage();
        if (is_file($stopPath)) unlink($stopPath);
        try {
            writeState($path, $state);
        } catch (Throwable $writeError) {
            error_log('Could not report recording failure: ' . $writeError->getMessage());
        }
        exit(1);
    }
    exit;
}

if (PHP_SAPI !== 'cli-server' ||
    !in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true) ||
    !in_array(strtolower($_SERVER['SERVER_NAME'] ?? ''), ['127.0.0.1', 'localhost', '::1', '[::1]'], true) ||
    isset($_SERVER['HTTP_FORWARDED']) || isset($_SERVER['HTTP_X_FORWARDED_FOR']) ||
    isset($_SERVER['HTTP_X_REAL_IP'])) {
    respond(403, ['error' => 'Recording is available only through a loopback PHP built-in server.']);
}
$host = $_SERVER['HTTP_HOST'] ?? '';
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (!preg_match('/\A(?:localhost|127\.0\.0\.1|\[::1\]):[0-9]+\z/i', $host) ||
    $origin !== 'http://' . $host ||
    ($_SERVER['HTTP_X_LADY_RECORDING'] ?? '') !== '1' ||
    ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    respond(403, ['error' => 'Invalid local recording request.']);
}
$input = json_decode(file_get_contents('php://input'), true);
if (!is_array($input)) respond(400, ['error' => 'Invalid recording request.']);
$action = $input['action'] ?? '';
try {
    if ($action === 'start') {
        $url = $input['url'] ?? '';
        $parts = is_string($url) ? parse_url($url) : false;
        if (!$parts || !in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true) ||
            empty($parts['host']) || isset($parts['user']) || isset($parts['pass']) ||
            preg_match('/[\x00-\x20\x7f]/', $url) || strlen($url) > 4096) {
            respond(400, ['error' => 'A valid HTTP or HTTPS stream URL is required.']);
        }
        if (!is_writable(__DIR__)) {
            respond(500, ['error' => 'The player folder is not writable by the PHP server.']);
        }
        if (!function_exists('exec') || !function_exists('proc_open')) {
            respond(500, ['error' => 'PHP must allow exec and proc_open to run FFmpeg.']);
        }
        $id = bin2hex(random_bytes(32));
        $path = statePath($id);
        $state = [
            'status' => 'starting',
            'url' => $url,
            'filename' => 'radio-' . date('Ymd-His') . '-' . substr($id, 0, 8) . '.mp3'
        ];
        $previousMask = umask(0077);
        try {
            writeState($path, $state);
        } finally {
            umask($previousMask);
        }
        if (PHP_OS_FAMILY === 'Windows') {
            if (preg_match('/[%!^&|<>]/', PHP_BINARY . __FILE__)) {
                throw new RuntimeException('The PHP or player path contains unsupported Windows shell characters.');
            }
            $command = 'start "" /B ' . escapeshellarg(PHP_BINARY) . ' ' .
                escapeshellarg(__FILE__) . ' --worker ' . escapeshellarg($id) . ' >NUL 2>&1';
        } else {
            $command = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__FILE__) .
                ' --worker ' . escapeshellarg($id) . ' >/dev/null 2>&1 &';
        }
        exec($command, $output, $code);
        if ($code !== 0) throw new RuntimeException('Could not launch the recording worker.');
        respond(202, ['id' => $id, 'status' => 'starting', 'filename' => $state['filename']]);
    }
    $id = $input['id'] ?? '';
    if (!is_string($id) || !preg_match('/\A[a-f0-9]{64}\z/', $id)) {
        respond(400, ['error' => 'Invalid recording ID.']);
    }
    $path = statePath($id);
    $state = readState($path);
    if (in_array($state['status'], ['starting', 'recording'], true) && !touch($path)) {
        throw new RuntimeException('Could not update recording heartbeat.');
    }
    if ($action === 'stop' && in_array($state['status'], ['starting', 'recording'], true)) {
        if (file_put_contents($path . '.stop', 'stop', LOCK_EX) === false) {
            throw new RuntimeException('Could not request recording stop.');
        }
    } elseif ($action !== 'status' && $action !== 'stop') {
        respond(400, ['error' => 'Invalid recording action.']);
    }
    unset($state['url']);
    respond(200, $state);
} catch (Throwable $error) {
    error_log('Local recording request failed: ' . $error->getMessage());
    respond(500, ['error' => $error->getMessage()]);
}
