extends Node2D
## LabRoot - the top-level lab scene. For Phase 0 this renders the HOLLOW II boot
## banner so the Godot project launches and exports. Richer lab presentation
## (CRT monitor SubViewport, disk selector, scare layers) builds on top of this.

@onready var _boot_label: Label = $BootLabel

func _ready() -> void:
	_boot_label.text = "HOLLOW II\n\nBOOTING...\n\n[ offline arcade ]"
	print("LabRoot ready - HOLLOW II boot")
