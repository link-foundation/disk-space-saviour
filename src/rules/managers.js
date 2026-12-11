/**
 * Package managers that install software into a home directory: Pixi and
 * Homebrew. Their download caches are safe to clear; their installation
 * roots hold the toolchains themselves, so removal sits in `moderate`,
 * needs an explicit consent flag, is held while the manager runs, and for
 * root-owned prefixes checks up front that this user can unlink the
 * directory (#82).
 */

export const MANAGER_RULES = [
  {
    id: 'pixi-cache',
    ecosystem: 'system',
    description: 'Pixi download and build cache (rattler)',
    paths: ['~/.cache/rattler'],
    busy: ['pixi'],
    directoryOnly: true,
  },
  {
    id: 'pixi-install',
    ecosystem: 'system',
    description: 'Pixi installation: binary, global environments and manifests',
    kind: 'package',
    tier: 'moderate',
    requiresConfirmation: 'removePixi',
    reason:
      'removes the whole Pixi installation: the pixi binary, its global environments and manifests; reinstall Pixi to restore it, and remove single environments first when possible',
    paths: ['~/.pixi'],
    directoryOnly: true,
    mtime: false,
    busy: ['pixi'],
    // The pixi binary lives in ~/.pixi/bin, which a normal shell keeps on
    // PATH; that entry is not evidence the installation is in use.
    searchPathBusy: false,
    shellCleanup: 'pixi',
  },
  {
    id: 'homebrew-prefix',
    ecosystem: 'system',
    description: 'Homebrew installation prefix with its installed formulas',
    kind: 'package',
    tier: 'moderate',
    requiresConfirmation: 'removeHomebrew',
    reason:
      'removes the whole Homebrew prefix and every formula it installed; run the official Homebrew uninstall script first, or `brew uninstall` individual formulas — reinstalling Homebrew restores it',
    paths: [
      '/home/linuxbrew/.linuxbrew',
      '~/.linuxbrew',
      '/opt/homebrew',
      '/usr/local/Homebrew',
    ],
    directoryOnly: true,
    mtime: false,
    busy: ['brew'],
    // The brew binary lives in <prefix>/bin, which `brew shellenv` puts on
    // PATH; that entry is not evidence the prefix is in use.
    searchPathBusy: false,
    // /home/linuxbrew, /opt and /usr/local are root-owned, so a normal user
    // cannot unlink the prefix; surface that up front, before removal starts.
    checkParentWritable: true,
    shellCleanup: 'homebrew',
  },
];
