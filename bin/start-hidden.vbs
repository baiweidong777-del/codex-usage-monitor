Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
binDir = fso.GetParentFolderName(WScript.ScriptFullName)
entry = fso.BuildPath(binDir, "codex-usage-monitor.mjs")
cmd = "node """ & entry & """"
shell.Run cmd, 0, False
