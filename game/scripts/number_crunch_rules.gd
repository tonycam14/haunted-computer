extends RefCounted
class_name NumberCrunchRules
## Number Crunch rule predicates - GDScript mirror of server/game/rules.ts.
## Integer arithmetic only, explicit predicates, no eval. The TypeScript side is
## the validated source of truth (1000-seed tests); this must stay behaviourally
## identical so the Godot canvas and the server agree.

static func is_multiple(value: int, k: int) -> bool:
	if k == 0:
		return false
	return value % k == 0

static func is_prime(value: int) -> bool:
	if value < 2:
		return false
	if value < 4:
		return true
	if value % 2 == 0:
		return false
	var d := 3
	while d * d <= value:
		if value % d == 0:
			return false
		d += 2
	return true

static func evaluate_expression(a: int, op: String, b: int) -> int:
	match op:
		"+": return a + b
		"-": return a - b
		"*": return a * b
	push_error("Unknown operator: %s" % op)
	return 0

static func rule_label(rule: Dictionary) -> String:
	match rule.get("kind"):
		"multiples": return "EAT MULTIPLES OF %d" % rule["k"]
		"primes": return "EAT PRIME NUMBERS"
		"expression": return "EAT EXPRESSIONS EQUAL TO %d" % rule["target"]
	return "EAT"
