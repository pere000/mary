<?php
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function failRequest($status, $message) {
    http_response_code($status);
    echo json_encode(['error' => $message]);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
    header('Allow: GET');
    failRequest(405, 'Only GET is supported.');
}

$playlist = $_GET['playlist'] ?? '';
$page = $_GET['page'] ?? '';
if (!is_string($playlist) || !preg_match('/\A[A-Za-z0-9_-]{1,128}\z/', $playlist) ||
    !is_string($page) || ($page !== '' && !preg_match('/\A[A-Za-z0-9_=-]{1,512}\z/', $page))) {
    failRequest(400, 'Invalid playlist ID or page token.');
}

$key = getenv('YOUTUBE_API_KEY');
if ($key === false || $key === '') {
    failRequest(503, 'YouTube playlist lookup is not configured.');
}

$params = [
    'part' => 'snippet,status',
    'maxResults' => 50,
    'playlistId' => $playlist,
    'key' => $key,
];
if ($page !== '') {
    $params['pageToken'] = $page;
}

$url = 'https://www.googleapis.com/youtube/v3/playlistItems?' .
    http_build_query($params, '', '&', PHP_QUERY_RFC3986);
$context = stream_context_create(['http' => [
    'timeout' => 15,
    'follow_location' => 0,
    'ignore_errors' => true,
]]);
$stream = @fopen($url, 'rb', false, $context);
if ($stream === false) {
    error_log('YouTube playlist lookup request failed.');
    failRequest(502, 'YouTube playlist lookup failed.');
}
$body = stream_get_contents($stream, 1024 * 1024 + 1);
$metadata = stream_get_meta_data($stream);
fclose($stream);
if ($body === false || strlen($body) > 1024 * 1024 ||
    !preg_match('/^HTTP\/\S+ 200(?:\s|$)/', $metadata['wrapper_data'][0] ?? '')) {
    error_log('YouTube playlist lookup returned an error or oversized response.');
    failRequest(502, 'YouTube playlist lookup failed.');
}
$data = json_decode($body, true);
if (!is_array($data) || !isset($data['items']) || !is_array($data['items'])) {
    error_log('YouTube playlist lookup returned invalid JSON.');
    failRequest(502, 'YouTube playlist lookup returned an invalid response.');
}

echo json_encode([
    'items' => $data['items'],
    'nextPageToken' => $data['nextPageToken'] ?? null,
]);
