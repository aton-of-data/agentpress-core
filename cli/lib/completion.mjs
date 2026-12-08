// `completion bash|zsh`: a script generated from the command table, so it cannot drift from it.
import { usageError } from './ui.mjs'

/** Words that follow a command word, besides flags. */
export const SUBCOMMANDS = {
  plugin: ['install', 'list'], eval: ['generate', 'run', 'retrieval'], license: ['status', 'verify', 'report'], db: ['status'], completion: ['bash', 'zsh'],
}

/**
 * @param {string} shell bash | zsh
 * @param {Record<string, { summary: string, options: Record<string, any> }>} commands
 * @returns {string}
 */
export function completionScript(shell, commands) {
  if (!['bash', 'zsh'].includes(shell ?? '')) throw usageError(shell ? `Unknown shell "${shell}": use bash or zsh.` : 'Missing shell: bash or zsh.', 'Usage: agentpress completion bash|zsh')
  const names = [...Object.keys(commands), 'help']
  const flags = c => [...Object.keys(commands[c].options), 'help'].map(f => `--${f}`)
  if (shell === 'bash') {
    const cases = Object.keys(commands).map(c => `    ${c}) opts="${[...(SUBCOMMANDS[c] ?? []), ...flags(c)].join(' ')}" ;;`).join('\n')
    return `# agentpress bash completion. Load it with: source <(agentpress completion bash)
_agentpress() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" cmd="\${COMP_WORDS[1]}" opts
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${names.join(' ')} --help --version" -- "$cur") )
    return
  fi
  case "$cmd" in
${cases}
    help) opts="${Object.keys(commands).join(' ')}" ;;
    *) opts="" ;;
  esac
  COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
}
complete -F _agentpress agentpress agentpress-core
`
  }
  const cases = Object.keys(commands).map(c => `    ${c}) _values 'option' ${[...(SUBCOMMANDS[c] ?? []), ...flags(c)].map(w => `'${w}'`).join(' ')} ;;`).join('\n')
  return `#compdef agentpress agentpress-core
# agentpress zsh completion. Load it with: source <(agentpress completion zsh)
_agentpress() {
  if (( CURRENT == 2 )); then
    _values 'command' ${names.map(n => `'${n}'`).join(' ')} '--help' '--version'
    return
  fi
  case "$words[2]" in
${cases}
    help) _values 'command' ${Object.keys(commands).map(n => `'${n}'`).join(' ')} ;;
  esac
}
if [ "$funcstack[1]" = "_agentpress" ]; then _agentpress "$@"; else compdef _agentpress agentpress agentpress-core; fi
`
}
