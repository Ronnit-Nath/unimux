# Unimux shell integration for bash (Git Bash). Loaded with `bash --init-file <this> -i`,
# which skips the login files, so load them here first. Emits:
#   OSC 133;A / 133;B  around the prompt
#   OSC 133;C          before a command runs (PS0, bash 4.4+)
#   OSC 133;D;<exit>   at the next prompt
#   OSC 9;9;"<path>"   current directory (drive paths only)

if [ -z "$__UNIMUX_INTEGRATION" ]; then
  __UNIMUX_INTEGRATION=1

  # Behave like the login shell Git Bash normally starts.
  if [ -r /etc/profile ]; then . /etc/profile; fi
  __unimux_loaded_user=0
  for __unimux_f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
    if [ -r "$__unimux_f" ]; then
      . "$__unimux_f"
      __unimux_loaded_user=1
      break
    fi
  done
  if [ "$__unimux_loaded_user" = 0 ] && [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi
  unset __unimux_f __unimux_loaded_user

  __unimux_status=0
  __unimux_first=1

  # First in PROMPT_COMMAND: remember the command's status and hand it on unchanged.
  __unimux_capture() {
    __unimux_status=$?
    return $__unimux_status
  }

  __unimux_winpath() {
    local p="$PWD"
    if [[ "$p" =~ ^/([a-zA-Z])(/.*)?$ ]]; then
      local rest="${BASH_REMATCH[2]:-/}"
      printf '%s:%s' "${BASH_REMATCH[1]^^}" "${rest//\//\\}"
      return 0
    fi
    return 1
  }

  # Last in PROMPT_COMMAND: markers, and keep A/B around PS1 even if a prompt tool rewrites it.
  __unimux_precmd() {
    if [ "$__unimux_first" = 1 ]; then
      __unimux_first=0
    else
      printf '\e]133;D;%s\a' "$__unimux_status"
    fi
    local win
    if win="$(__unimux_winpath)"; then printf '\e]9;9;"%s"\a' "$win"; fi
    case "$PS1" in
      *'133;A'*) ;;
      *) PS1='\[\e]133;A\a\]'"$PS1"'\[\e]133;B\a\]' ;;
    esac
    return $__unimux_status
  }

  __unimux_pc="${PROMPT_COMMAND%;}"
  PROMPT_COMMAND="__unimux_capture${__unimux_pc:+;$__unimux_pc};__unimux_precmd"
  unset __unimux_pc
  # PS0 is printed after a command is read, before it runs (\[ \] are only for PS1).
  PS0="${PS0}"'\e]133;C\a'
fi
