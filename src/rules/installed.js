/**
 * Installed software that is not a cache: IDE builds managed by JetBrains
 * Toolbox, the Steam client library, global pip packages and editor user
 * data left behind by an uninstalled editor. None of it is re-created on
 * demand, so every rule sits in `moderate` or `aggressive` and needs an
 * explicit consent flag. Each reason names the official uninstall path
 * first and what a manual removal would delete or preserve.
 */

export const INSTALLED_RULES = [
  {
    id: 'jetbrains-toolbox-apps',
    ecosystem: 'ide',
    description: 'JetBrains IDE build installed by Toolbox',
    kind: 'package',
    tier: 'moderate',
    requiresConfirmation: 'removeJetbrainsToolboxApps',
    reason:
      'reinstallable from JetBrains Toolbox; uninstall the product in Toolbox first — manual removal deletes only this build directory, never projects or settings',
    // Only product directories holding a `product-info.json` manifest count;
    // the scanner verifies the manifest before reporting a product.
    discover: 'toolbox-apps',
    directoryOnly: true,
    mtime: false,
    paths: [],
    roots: ['~/.local/share/JetBrains/Toolbox/apps'],
    busy: [
      'clion',
      'pycharm',
      'rider',
      'webstorm',
      'idea',
      'goland',
      'datagrip',
      'phpstorm',
      'rubymine',
      'jetbrains',
    ],
  },
  {
    id: 'steam-client-data',
    ecosystem: 'games',
    description: 'Steam client data: games, Proton prefixes and saves',
    kind: 'package',
    tier: 'aggressive',
    requiresConfirmation: 'removeSteamData',
    reason:
      'deletes every downloaded game, Proton prefix and save that is not synced to the Steam Cloud; uninstall individual games through Steam first to keep their saves',
    paths: ['~/.local/share/Steam'],
    directoryOnly: true,
    mtime: false,
    busy: ['steam', 'steamwebhelper'],
  },
  {
    id: 'steam-launcher-links',
    ecosystem: 'games',
    description: 'Steam launcher links left in the home directory',
    kind: 'leftover',
    tier: 'moderate',
    requiresConfirmation: 'removeSteamData',
    reason:
      'the ~/.steam directory only links into the Steam client data; removing it deletes no games, and a reinstall recreates it',
    paths: ['~/.steam'],
    mtime: false,
    busy: ['steam'],
  },
  {
    id: 'python-global-packages',
    ecosystem: 'python',
    description: 'Python packages installed globally with pip',
    kind: 'package',
    tier: 'moderate',
    requiresConfirmation: 'removePythonPackages',
    reason:
      'reinstallable with pip; uninstall individual packages with `python3 -m pip uninstall <name>` first — removing deletes every global package of this interpreter',
    paths: [
      '~/.local/lib/python*/site-packages',
      '~/Library/Python/*/lib/python/site-packages',
    ],
    directoryOnly: true,
    mtime: false,
    busy: [],
  },
  {
    id: 'vscode-user-data-leftover',
    ecosystem: 'ide',
    description:
      'VS Code settings and workspace state left behind when VS Code is no longer installed',
    kind: 'leftover',
    tier: 'moderate',
    requiresConfirmation: 'removeVscodeUserData',
    reason:
      'no VS Code installation uses these settings; removing deletes settings, keybindings, snippets and workspace storage, while project folders stay untouched',
    discover: 'vscode-leftover',
    directoryOnly: true,
    mtime: false,
    paths: [],
    roots: ['~/.config/Code/User', '~/.config/Code - Insiders/User'],
    recheck: 'vscode-leftover',
    busy: ['code'],
  },
];
