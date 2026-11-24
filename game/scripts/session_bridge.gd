extends Node
class_name SessionBridge
## Talks to the local backend (section 8 API). In web export, the game is served
## from the same loopback origin, so requests are same-origin. The session token
## is passed from the launcher via the page URL fragment and handed to the game
## through JavaScriptBridge in the web build.

signal profile_loaded(profile: Dictionary)
signal scare_selected(scare: Dictionary)

var base_url := "http://127.0.0.1:4317"
var session_token := ""
var _http := HTTPRequest.new()

func _ready() -> void:
	add_child(_http)

func _headers() -> PackedStringArray:
	return PackedStringArray([
		"Content-Type: application/json",
		"x-session-token: %s" % session_token,
	])

func create_run(game_id: String, seed: int, costume_id: String) -> void:
	var body := JSON.stringify({
		"gameId": game_id, "seed": seed, "contentVersion": 1, "costumeId": costume_id,
	})
	_http.request(base_url + "/api/runs", _headers(), HTTPClient.METHOD_POST, body)

func commit_failure(run_id: String, event_id: String, game_id: String) -> void:
	var body := JSON.stringify({"eventId": event_id, "kind": "run_failed", "gameId": game_id})
	_http.request("%s/api/runs/%s/events" % [base_url, run_id], _headers(), HTTPClient.METHOD_POST, body)
