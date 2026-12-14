/**
 * @license
 * Copyright 2025 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ThemeDefinition } from './types.js';

/**
 * Dark theme optimized for dark terminal backgrounds.
 * Uses vibrant colors for visibility against dark backgrounds.
 */
export const darkTheme: ThemeDefinition = {
  name: 'dark',
  vars: {
    // Base colors
    cyan: '#86c8cd',
    green: '#90cfa7',
    red: '#e9948d',
    yellow: '#e5c794',
    blue: '#9bbde3',
    magenta: '#c8a8db',
    orange: '#e5b77b',
    // Grays
    gray100: '#f5f5f5',
    gray200: '#eeeeee',
    gray300: '#e0e0e0',
    gray400: '#bdbdbd',
    gray500: '#a3afb5',
    gray600: '#95a2a8',
    gray700: '#616161',
    gray800: '#424242',
    gray900: '#212121',
    // Backgrounds
    bgDark: '#1a1a1a',
    bgMedium: '#262e34',
    bgLight: '#3a3a3a',
  },
  colors: {
    // Core UI
    accent: 'cyan',
    border: 'gray700',
    borderAccent: 'cyan',
    borderMuted: 'gray800',
    success: 'green',
    error: 'red',
    warning: 'orange',
    muted: 'gray500',
    dim: 'gray200',
    text: 'gray200',
    // Backgrounds & Content
    userMessageBg: 'bgMedium',
    userMessageText: 'gray100',
    toolPendingBg: 'bgLight',
    toolSuccessBg: '#1b3d1b',
    toolErrorBg: '#3d1b1b',
    toolTitle: 'cyan',
    toolOutput: 'gray400',
    // Diff Colors
    diffAdded: '#a2d6b5',
    diffRemoved: '#efa4a0',
    diffAddedBg: '#21382e',
    diffRemovedBg: '#40292b',
    selectionBg: '#283e49',
    selectionText: '#e4eeef',
    diffContext: 'gray500',
    // Syntax Highlighting
    syntaxComment: 'gray600',
    syntaxKeyword: 'magenta',
    syntaxFunction: 'blue',
    syntaxVariable: 'cyan',
    syntaxString: 'green',
    syntaxNumber: 'yellow',
    syntaxType: 'cyan',
    syntaxOperator: 'gray300',
    syntaxPunctuation: 'gray400',
    // Markdown
    mdHeading: 'cyan',
    mdLink: 'blue',
    mdLinkUrl: 'gray500',
    mdCode: 'orange',
    mdCodeBlock: 'gray300',
    mdCodeBlockBorder: 'gray700',
    mdQuote: 'gray400',
    mdQuoteBorder: 'gray600',
    mdHr: 'gray700',
    mdListBullet: 'cyan',
  },
};

/**
 * Dracula theme - popular dark theme with vibrant colors.
 * Based on the official Dracula color palette.
 */
const draculaTheme: ThemeDefinition = {
  name: 'dracula',
  vars: {
    // Dracula palette
    background: '#282a36',
    currentLine: '#44475a',
    foreground: '#f8f8f2',
    comment: '#6272a4',
    cyan: '#8be9fd',
    green: '#50fa7b',
    orange: '#ffb86c',
    pink: '#ff79c6',
    purple: '#bd93f9',
    red: '#ff5555',
    yellow: '#f1fa8c',
    // Additional grays
    gray100: '#f8f8f2',
    gray200: '#e6e6e6',
    gray300: '#bfbfbf',
    gray400: '#6272a4',
    gray500: '#44475a',
    gray600: '#383a46',
    gray700: '#282a36',
    gray800: '#21222c',
    gray900: '#191a21',
  },
  colors: {
    // Core UI
    accent: 'purple',
    border: 'comment',
    borderAccent: 'purple',
    borderMuted: 'currentLine',
    success: 'green',
    error: 'red',
    warning: 'orange',
    muted: 'comment',
    dim: 'foreground',
    text: 'foreground',
    // Backgrounds & Content
    userMessageBg: 'currentLine',
    userMessageText: 'foreground',
    toolPendingBg: 'gray800',
    toolSuccessBg: '#1e3a1e',
    toolErrorBg: '#3a1e1e',
    toolTitle: 'purple',
    toolOutput: 'foreground',
    // Diff Colors
    diffAdded: '#a0e8b2',
    diffRemoved: '#ffb1bc',
    diffAddedBg: '#263c39',
    diffRemovedBg: '#492e41',
    selectionBg: '#413753',
    selectionText: '#f8f8f2',
    diffContext: '#95a0bf',
    // Syntax Highlighting
    syntaxComment: '#95a0bf',
    syntaxKeyword: 'pink',
    syntaxFunction: 'green',
    syntaxVariable: 'foreground',
    syntaxString: 'yellow',
    syntaxNumber: 'purple',
    syntaxType: 'cyan',
    syntaxOperator: 'pink',
    syntaxPunctuation: 'foreground',
    // Markdown
    mdHeading: 'purple',
    mdLink: 'cyan',
    mdLinkUrl: 'comment',
    mdCode: 'green',
    mdCodeBlock: 'foreground',
    mdCodeBlockBorder: 'comment',
    mdQuote: 'yellow',
    mdQuoteBorder: 'comment',
    mdHr: 'comment',
    mdListBullet: 'cyan',
  },
};

/**
 * Sandy theme - warm, earthy tones inspired by desert landscapes.
 * Perfect for a cozy, muted aesthetic.
 */
const sandyTheme: ThemeDefinition = {
  name: 'sandy',
  vars: {
    // Sandy/desert palette
    sand: '#e8d5b7',
    sandDark: '#d4c4a8',
    sandLight: '#f5ece0',
    terracotta: '#c45c3e',
    rust: '#a04030',
    cactus: '#6b8e23',
    sage: '#8fbc8f',
    clay: '#8b6914',
    dune: '#c4a35a',
    stone: '#7a6a5a',
    adobe: '#bc8f8f',
    // Grays (warm-tinted)
    gray100: '#f5f0e8',
    gray200: '#e8e0d5',
    gray300: '#d5c8b8',
    gray400: '#a89888',
    gray500: '#8a7a6a',
    gray600: '#6a5a4a',
    gray700: '#4a3a2a',
    gray800: '#3a2a1a',
    gray900: '#2a1a0a',
  },
  colors: {
    // Core UI
    accent: 'terracotta',
    border: 'stone',
    borderAccent: 'terracotta',
    borderMuted: 'gray600',
    success: 'cactus',
    error: 'rust',
    warning: 'dune',
    muted: 'stone',
    dim: 'gray100',
    text: 'gray100',
    // Backgrounds & Content
    userMessageBg: 'gray700',
    userMessageText: 'gray100',
    toolPendingBg: 'gray800',
    toolSuccessBg: '#2a3a2a',
    toolErrorBg: '#3a2a2a',
    toolTitle: 'terracotta',
    toolOutput: 'gray300',
    // Diff Colors
    diffAdded: '#c7d9a0',
    diffRemoved: '#f2b29c',
    diffAddedBg: '#343d2c',
    diffRemovedBg: '#493029',
    selectionBg: '#493a31',
    selectionText: '#f5ece0',
    diffContext: '#aea296',
    // Syntax Highlighting
    syntaxComment: '#aea296',
    syntaxKeyword: '#d7947f',
    syntaxFunction: '#97ad62',
    syntaxVariable: 'dune',
    syntaxString: 'sage',
    syntaxNumber: '#b8a26d',
    syntaxType: '#c39b9a',
    syntaxOperator: 'gray300',
    syntaxPunctuation: '#b0a192',
    // Markdown
    mdHeading: 'terracotta',
    mdLink: 'cactus',
    mdLinkUrl: 'stone',
    mdCode: 'dune',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'stone',
    mdQuote: 'sage',
    mdQuoteBorder: 'stone',
    mdHr: 'gray600',
    mdListBullet: 'terracotta',
  },
};

/**
 * TUI theme - New Zealand inspired colors for terminal.
 * Features silver fern greens, paua shell blues/purples, and Maori-inspired accents.
 */
const tuiTheme: ThemeDefinition = {
  name: 'tui',
  vars: {
    // New Zealand palette
    silverFern: '#7fb069',      // Silver fern green
    fernDark: '#4a7c3f',        // Dark fern
    paua: '#4b0082',            // Paua shell purple
    pauaBlue: '#1e90ff',        // Paua shell blue
    pauaTeal: '#20b2aa',        // Paua teal highlights
    kowhai: '#ffd700',          // Kowhai yellow
    pohutukawa: '#dc143c',      // Pohutukawa red
    kiwi: '#8b4513',            // Kiwi brown
    sky: '#87ceeb',             // NZ sky blue
    snow: '#f0f8ff',            // Southern Alps snow
    obsidian: '#1a1a2e',        // Maori obsidian
    // Grays (cool-tinted)
    gray100: '#e8f0f0',
    gray200: '#c0d0d8',
    gray300: '#90a8b0',
    gray400: '#607880',
    gray500: '#405058',
    gray600: '#303840',
    gray700: '#202830',
    gray800: '#151c22',
    gray900: '#0a1015',
  },
  colors: {
    // Core UI
    accent: 'pauaBlue',
    border: 'gray500',
    borderAccent: 'pauaTeal',
    borderMuted: 'gray600',
    success: 'silverFern',
    error: 'pohutukawa',
    warning: 'kowhai',
    muted: 'gray400',
    dim: 'snow',
    text: 'snow',
    // Backgrounds & Content
    userMessageBg: 'gray700',
    userMessageText: 'snow',
    toolPendingBg: 'gray800',
    toolSuccessBg: '#1a2a1a',
    toolErrorBg: '#2a1a1a',
    toolTitle: 'pauaTeal',
    toolOutput: 'gray200',
    // Diff Colors
    diffAdded: '#a7dbb1',
    diffRemoved: '#f2a0ae',
    diffAddedBg: '#20372f',
    diffRemovedBg: '#432a34',
    selectionBg: '#243e4b',
    selectionText: '#edf4ed',
    diffContext: '#8b9ea6',
    // Syntax Highlighting
    syntaxComment: '#8b9ea6',
    syntaxKeyword: '#ab90cb',
    syntaxFunction: '#3b9fff',
    syntaxVariable: 'pauaTeal',
    syntaxString: 'silverFern',
    syntaxNumber: 'kowhai',
    syntaxType: 'sky',
    syntaxOperator: 'gray200',
    syntaxPunctuation: 'gray300',
    // Markdown
    mdHeading: 'pauaBlue',
    mdLink: 'pauaTeal',
    mdLinkUrl: 'gray400',
    mdCode: 'silverFern',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'gray500',
    mdQuote: 'kowhai',
    mdQuoteBorder: 'gray500',
    mdHr: 'gray600',
    mdListBullet: 'pauaTeal',
  },
};

/**
 * GitHub Dark theme - based on the GitHub Dark terminal color palette.
 * Features GitHub's signature blue accents, muted grays, and vivid diff colors.
 */
export const githubDarkTheme: ThemeDefinition = {
  name: 'github-dark',
  vars: {
    // GitHub Dark ANSI palette (colors 0–15)
    gray: '#6e7681',            // ANSI 0/8 - muted gray
    red: '#f97583',             // ANSI 1 - coral red
    green: '#3fb950',           // ANSI 2 - green
    yellow: '#d29922',          // ANSI 3 - orange/yellow
    blue: '#79c0ff',            // ANSI 4 - blue
    purple: '#d2a8ff',          // ANSI 5 - purple
    cyan: '#56d4dd',            // ANSI 6 - cyan
    lightGray: '#8b949e',       // ANSI 7 - light gray
    brightRed: '#ffa198',       // ANSI 9 - light pink
    brightGreen: '#56d364',     // ANSI 10 - light green
    brightYellow: '#e3b341',    // ANSI 11 - light orange
    brightBlue: '#a5d6ff',      // ANSI 12 - light blue
    brightCyan: '#76e4f7',      // ANSI 14 - light cyan
    white: '#ffffff',           // ANSI 15 - white
    // GitHub Dark semantic backgrounds
    bg: '#0d1117',
    bgSurface: '#161b22',
    bgOverlay: '#1c2128',
    borderDefault: '#30363d',
    fgDefault: '#e6edf3',
  },
  colors: {
    // Core UI
    accent: 'blue',
    border: 'borderDefault',
    borderAccent: 'blue',
    borderMuted: '#21262d',
    success: 'green',
    error: 'red',
    warning: 'yellow',
    muted: 'lightGray',
    dim: 'fgDefault',
    text: 'fgDefault',
    // Backgrounds & Content
    userMessageBg: 'bgSurface',
    userMessageText: 'fgDefault',
    toolPendingBg: 'bgOverlay',
    toolSuccessBg: '#0f2d16',
    toolErrorBg: '#3d1418',
    toolTitle: 'blue',
    toolOutput: 'lightGray',
    // Diff Colors
    diffAdded: '#9cddb1',
    diffRemoved: '#ffa8ad',
    diffAddedBg: '#19362a',
    diffRemovedBg: '#45262c',
    selectionBg: '#22374e',
    selectionText: '#dde9f7',
    diffContext: '#9099a3',
    // Syntax Highlighting
    syntaxComment: '#929aa3',
    syntaxKeyword: 'red',
    syntaxFunction: 'purple',
    syntaxVariable: 'brightBlue',
    syntaxString: 'brightBlue',
    syntaxNumber: 'blue',
    syntaxType: 'brightRed',
    syntaxOperator: 'red',
    syntaxPunctuation: '#9099a3',
    // Markdown
    mdHeading: 'blue',
    mdLink: 'blue',
    mdLinkUrl: 'lightGray',
    mdCode: 'brightCyan',
    mdCodeBlock: 'fgDefault',
    mdCodeBlockBorder: 'borderDefault',
    mdQuote: 'lightGray',
    mdQuoteBorder: 'borderDefault',
    mdHr: 'borderDefault',
    mdListBullet: 'blue',
  },
};

const auroraTheme: ThemeDefinition = {
  name: 'aurora',
  vars: {
    background: '#111216',
    surface: '#1b1c22',
    raised: '#222326',
    periwinkle: '#9b9ef5',
    pearl: '#e4e5ec',
    silver: '#bfc1cc',
    slate: '#a4a6b2',
    mint: '#86cfa3',
    rose: '#ed9a9a',
    amber: '#e2be80',
    blue: '#a5b9e8',
    violet: '#b8a5e5',
    sage: '#9ccfb1',
    border: '#505460',
    borderMuted: '#34363f',
  },
  colors: {
    accent: 'periwinkle',
    border: 'border',
    borderAccent: 'periwinkle',
    borderMuted: 'borderMuted',
    success: 'mint',
    error: 'rose',
    warning: 'amber',
    muted: 'slate',
    dim: 'silver',
    text: 'pearl',
    userMessageBg: 'raised',
    userMessageText: 'pearl',
    toolPendingBg: 'surface',
    toolSuccessBg: '#22312b',
    toolErrorBg: '#34242a',
    toolTitle: 'periwinkle',
    toolOutput: 'silver',
    diffAdded: '#a6dfbc',
    diffRemoved: '#f4b2b9',
    diffAddedBg: '#1d352d',
    diffRemovedBg: '#40232d',
    selectionBg: '#34344f',
    selectionText: '#eeeffb',
    diffContext: 'slate',
    syntaxComment: 'slate',
    syntaxKeyword: 'violet',
    syntaxFunction: 'blue',
    syntaxVariable: 'pearl',
    syntaxString: 'sage',
    syntaxNumber: 'amber',
    syntaxType: 'periwinkle',
    syntaxOperator: 'silver',
    syntaxPunctuation: 'silver',
    mdHeading: 'periwinkle',
    mdLink: 'blue',
    mdLinkUrl: 'slate',
    mdCode: 'violet',
    mdCodeBlock: 'pearl',
    mdCodeBlockBorder: 'border',
    mdQuote: 'silver',
    mdQuoteBorder: 'border',
    mdHr: 'borderMuted',
    mdListBullet: 'periwinkle',
  },
};

const tuataraTheme: ThemeDefinition = {
  name: 'tuatara',
  vars: {
    burrow: '#171c17',
    surface: '#242d23',
    raised: '#303c2d',
    lichen: '#b7c98a',
    fern: '#9cba91',
    clay: '#e69a83',
    amber: '#d9bd7b',
    mist: '#9fc2c4',
    iris: '#c0afd2',
    sky: '#b7c7dc',
    bone: '#dfdfcf',
    stone: '#b8c0ad',
    quiet: '#9da992',
    border: '#64745b',
    borderMuted: '#404c39',
  },
  colors: {
    accent: 'lichen',
    border: 'border',
    borderAccent: 'lichen',
    borderMuted: 'borderMuted',
    success: 'fern',
    error: 'clay',
    warning: 'amber',
    muted: 'quiet',
    dim: 'stone',
    text: 'bone',
    userMessageBg: 'raised',
    userMessageText: 'bone',
    toolPendingBg: 'surface',
    toolSuccessBg: '#263527',
    toolErrorBg: '#3b2925',
    toolTitle: 'lichen',
    toolOutput: 'stone',
    diffAdded: '#bfd59f',
    diffRemoved: '#f1b297',
    diffAddedBg: '#2c3a28',
    diffRemovedBg: '#412e29',
    selectionBg: '#3a4534',
    selectionText: '#e5ecd6',
    diffContext: 'quiet',
    syntaxComment: 'quiet',
    syntaxKeyword: 'iris',
    syntaxFunction: 'mist',
    syntaxVariable: 'bone',
    syntaxString: 'lichen',
    syntaxNumber: 'amber',
    syntaxType: 'sky',
    syntaxOperator: 'clay',
    syntaxPunctuation: 'stone',
    mdHeading: 'lichen',
    mdLink: 'mist',
    mdLinkUrl: 'quiet',
    mdCode: 'amber',
    mdCodeBlock: 'bone',
    mdCodeBlockBorder: 'border',
    mdQuote: 'stone',
    mdQuoteBorder: 'border',
    mdHr: 'borderMuted',
    mdListBullet: 'lichen',
  },
};

export const cappadociaTheme: ThemeDefinition = {
  name: 'cappadocia',
  vars: {
    roseTuff: '#c46a58',
    valleyClay: '#8f4638',
    balloonRed: '#e65a4f',
    balloonBlue: '#4aa3c7',
    sunriseGold: '#f4b95f',
    apricotSky: '#f2a56f',
    chalkWhite: '#fff0df',
    night: '#1a1114',
    surface: '#27191a',
    surfaceLight: '#3a2421',
    gray100: '#fff2e5',
    gray200: '#ead1bf',
    gray300: '#caa895',
    gray400: '#a77e70',
    gray500: '#805f58',
    gray600: '#614741',
    gray700: '#442d2a',
    gray800: '#2b1d1b',
    gray900: '#170f0e',
  },
  colors: {
    accent: 'sunriseGold',
    border: 'gray600',
    borderAccent: 'balloonBlue',
    borderMuted: 'gray700',
    success: 'balloonBlue',
    error: 'balloonRed',
    warning: 'sunriseGold',
    muted: 'gray400',
    dim: 'gray100',
    text: 'chalkWhite',
    userMessageBg: 'surfaceLight',
    userMessageText: 'chalkWhite',
    toolPendingBg: 'surface',
    toolSuccessBg: '#17313a',
    toolErrorBg: '#3a1818',
    toolTitle: 'sunriseGold',
    toolOutput: 'gray200',
    diffAdded: '#c3dba7',
    diffRemoved: '#ffb39b',
    diffAddedBg: '#333d2c',
    diffRemovedBg: '#492c29',
    selectionBg: '#4a3530',
    selectionText: '#fff0df',
    diffContext: '#be9c8d',
    syntaxComment: '#b89f93',
    syntaxKeyword: '#d79583',
    syntaxFunction: '#63aeca',
    syntaxVariable: 'chalkWhite',
    syntaxString: 'sunriseGold',
    syntaxNumber: 'apricotSky',
    syntaxType: '#63aeca',
    syntaxOperator: '#ee877a',
    syntaxPunctuation: 'gray300',
    mdHeading: 'sunriseGold',
    mdLink: 'balloonBlue',
    mdLinkUrl: 'gray400',
    mdCode: 'apricotSky',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'gray600',
    mdQuote: 'chalkWhite',
    mdQuoteBorder: 'roseTuff',
    mdHr: 'gray700',
    mdListBullet: 'sunriseGold',
  },
};

export const rioTheme: ThemeDefinition = {
  name: 'rio',
  vars: {
    macawBlue: '#1f8edb',
    macawDeepBlue: '#00539f',
    macawCyan: '#39c7d7',
    macawGold: '#ffc857',
    rainforest: '#0f9d58',
    palm: '#45c46f',
    hibiscus: '#f05a70',
    cloudWhite: '#effcff',
    night: '#06121f',
    surface: '#0b1e2d',
    surfaceLight: '#102d42',
    gray100: '#eaf8ff',
    gray200: '#c9e5f1',
    gray300: '#9ac3d6',
    gray400: '#6e99ad',
    gray500: '#4e778c',
    gray600: '#36596c',
    gray700: '#213948',
    gray800: '#142534',
    gray900: '#07131e',
  },
  colors: {
    accent: 'macawCyan',
    border: 'gray600',
    borderAccent: 'macawBlue',
    borderMuted: 'gray700',
    success: 'palm',
    error: 'hibiscus',
    warning: 'macawGold',
    muted: 'gray400',
    dim: 'gray100',
    text: 'cloudWhite',
    userMessageBg: 'surfaceLight',
    userMessageText: 'cloudWhite',
    toolPendingBg: 'surface',
    toolSuccessBg: '#123728',
    toolErrorBg: '#3b1a25',
    toolTitle: 'macawCyan',
    toolOutput: 'gray200',
    diffAdded: '#99dfb7',
    diffRemoved: '#ffa9b7',
    diffAddedBg: '#163a30',
    diffRemovedBg: '#422739',
    selectionBg: '#173b48',
    selectionText: '#d5f0f2',
    diffContext: '#7ba3b5',
    syntaxComment: '#82a2b1',
    syntaxKeyword: 'macawGold',
    syntaxFunction: 'macawCyan',
    syntaxVariable: 'cloudWhite',
    syntaxString: 'palm',
    syntaxNumber: 'macawGold',
    syntaxType: '#49a4e2',
    syntaxOperator: 'macawCyan',
    syntaxPunctuation: 'gray300',
    mdHeading: 'macawCyan',
    mdLink: 'macawBlue',
    mdLinkUrl: 'gray400',
    mdCode: 'macawGold',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'gray600',
    mdQuote: 'macawGold',
    mdQuoteBorder: 'macawDeepBlue',
    mdHr: 'gray700',
    mdListBullet: 'macawCyan',
  },
};

export const australiaTheme: ThemeDefinition = {
  name: 'australia',
  vars: {
    oceanBlue: '#0057b8',
    unionBlue: '#012169',
    gold: '#ffcd00',
    eucalyptus: '#6f9e60',
    wattle: '#f6c945',
    redOchre: '#c1440e',
    sand: '#f2d7a0',
    sky: '#5bc0eb',
    night: '#07111f',
    surface: '#101c2e',
    surfaceLight: '#182842',
    gray100: '#eef6ff',
    gray200: '#d1e3f4',
    gray300: '#a9bed3',
    gray400: '#7a91a8',
    gray500: '#5b7188',
    gray600: '#405368',
    gray700: '#263648',
    gray800: '#172536',
    gray900: '#08121d',
  },
  colors: {
    accent: 'gold',
    border: 'gray600',
    borderAccent: 'oceanBlue',
    borderMuted: 'gray700',
    success: 'eucalyptus',
    error: 'redOchre',
    warning: 'wattle',
    muted: 'gray400',
    dim: 'gray100',
    text: 'gray100',
    userMessageBg: 'surfaceLight',
    userMessageText: 'gray100',
    toolPendingBg: 'surface',
    toolSuccessBg: '#19301f',
    toolErrorBg: '#3d1c13',
    toolTitle: 'gold',
    toolOutput: 'gray200',
    diffAdded: '#b7d5a0',
    diffRemoved: '#ffb092',
    diffAddedBg: '#29392b',
    diffRemovedBg: '#472d28',
    selectionBg: '#35404a',
    selectionText: '#f5e7c0',
    diffContext: '#8da1b6',
    syntaxComment: '#90a1b3',
    syntaxKeyword: 'gold',
    syntaxFunction: 'sky',
    syntaxVariable: 'gray100',
    syntaxString: '#7ea973',
    syntaxNumber: 'wattle',
    syntaxType: 'sand',
    syntaxOperator: 'sky',
    syntaxPunctuation: 'gray300',
    mdHeading: 'gold',
    mdLink: 'sky',
    mdLinkUrl: 'gray400',
    mdCode: 'wattle',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'gray600',
    mdQuote: 'sand',
    mdQuoteBorder: 'oceanBlue',
    mdHr: 'gray700',
    mdListBullet: 'gold',
  },
};

/**
 * Autohand brand theme (BRAND.md v1.1): black and white, with the accent in ink.
 * Status colours (red, green, amber) appear only on the status and diff tokens.
 */
export const autohandTheme: ThemeDefinition = {
  name: 'autohand',
  neutralGreys256: true,
  vars: {
    canvas: '#08090A',
    card: '#171A1F',
    ink: '#F4F7F5',
    secondary: '#C9CBCA',
    tertiary: '#8E908F',
    hairline: '#2A2E36',
    // Status only: each is at least 4.5:1 on canvas and card.
    red: '#E05D5D',
    green: '#46A758',
    amber: '#E2A336',
  },
  colors: {
    accent: 'ink',
    border: 'hairline',
    borderAccent: 'ink',
    borderMuted: 'hairline',
    success: 'green',
    error: 'red',
    warning: 'amber',
    muted: 'tertiary',
    dim: 'secondary',
    text: 'ink',
    userMessageBg: 'card',
    userMessageText: 'ink',
    toolPendingBg: 'card',
    toolSuccessBg: 'card',
    toolErrorBg: 'card',
    toolTitle: 'ink',
    toolOutput: 'secondary',
    diffAdded: '#a4d4af',
    diffRemoved: '#e8aaaa',
    diffAddedBg: '#203429',
    diffRemovedBg: '#3c282d',
    diffContext: '#969897',
    syntaxComment: '#969897',
    syntaxKeyword: 'ink',
    syntaxFunction: 'ink',
    syntaxVariable: 'secondary',
    syntaxString: 'secondary',
    syntaxNumber: 'ink',
    syntaxType: 'ink',
    syntaxOperator: 'secondary',
    syntaxPunctuation: '#969897',
    mdHeading: 'ink',
    mdLink: 'ink',
    mdLinkUrl: 'tertiary',
    mdCode: 'ink',
    mdCodeBlock: 'secondary',
    mdCodeBlockBorder: 'hairline',
    mdQuote: 'secondary',
    mdQuoteBorder: 'hairline',
    mdHr: 'hairline',
    mdListBullet: 'tertiary',
    composerBorder: 'hairline',
    selectionText: 'canvas',
    selectionBg: 'ink',
    commandAccent: 'ink',
  },
};

/**
 * Light theme - optimized for light terminal backgrounds.
 * Uses darker, more saturated colors for visibility against light backgrounds.
 */
export const lightTheme: ThemeDefinition = {
  name: 'light',
  vars: {
    // Base colors (darker for light bg)
    cyan: '#23677b',
    green: '#388e3c',
    red: '#d32f2f',
    yellow: '#866000',
    blue: '#355f91',
    magenta: '#88436d',
    orange: '#905521',
    // Grays (inverted)
    gray100: '#212121',
    gray200: '#424242',
    gray300: '#616161',
    gray400: '#566570',
    gray500: '#65737b',
    gray600: '#bdbdbd',
    gray700: '#e0e0e0',
    gray800: '#eeeeee',
    gray900: '#edf2f4',
    // Backgrounds
    bgLight: '#ffffff',
    bgMedium: '#edf2f4',
    bgDark: '#eeeeee',
  },
  colors: {
    // Core UI
    accent: 'cyan',
    border: 'gray600',
    borderAccent: 'cyan',
    borderMuted: 'gray700',
    success: 'green',
    error: 'red',
    warning: 'yellow',
    muted: 'gray400',
    dim: 'gray100',
    text: 'gray100',
    // Backgrounds & Content
    userMessageBg: 'bgMedium',
    userMessageText: 'gray100',
    toolPendingBg: 'bgDark',
    toolSuccessBg: '#e8f5e9',
    toolErrorBg: '#ffebee',
    toolTitle: 'cyan',
    toolOutput: 'gray300',
    // Diff Colors
    diffAdded: '#266445',
    diffRemoved: '#992e40',
    diffAddedBg: '#dcefe2',
    diffRemovedBg: '#f9e0e0',
    selectionBg: '#d6e7ec',
    selectionText: '#173746',
    diffContext: 'gray400',
    // Syntax Highlighting
    syntaxComment: '#5d6970',
    syntaxKeyword: 'magenta',
    syntaxFunction: 'blue',
    syntaxVariable: 'cyan',
    syntaxString: '#327436',
    syntaxNumber: 'orange',
    syntaxType: 'cyan',
    syntaxOperator: 'gray300',
    syntaxPunctuation: 'gray400',
    // Markdown
    mdHeading: 'cyan',
    mdLink: 'blue',
    mdLinkUrl: 'gray400',
    mdCode: 'orange',
    mdCodeBlock: 'gray200',
    mdCodeBlockBorder: 'gray600',
    mdQuote: 'gray300',
    mdQuoteBorder: 'gray500',
    mdHr: 'gray600',
    mdListBullet: 'cyan',
  },
};

/**
 * Map of built-in theme names to their definitions.
 */
export const builtInThemes: Record<string, ThemeDefinition> = {
  aurora: auroraTheme,
  dark: darkTheme,
  light: lightTheme,
  dracula: draculaTheme,
  sandy: sandyTheme,
  tui: tuiTheme,
  tuatara: tuataraTheme,
  'github-dark': githubDarkTheme,
  cappadocia: cappadociaTheme,
  rio: rioTheme,
  australia: australiaTheme,
  autohand: autohandTheme,
};

const legacyBuiltInThemeAliases: Record<string, string> = {
  turkey: 'cappadocia',
  brazil: 'rio',
};

/**
 * Get a built-in theme by name.
 */
export function getBuiltInTheme(name: string): ThemeDefinition | undefined {
  return builtInThemes[name] ?? builtInThemes[legacyBuiltInThemeAliases[name] ?? ''];
}

/**
 * Check if a theme name refers to a built-in theme.
 */
export function isBuiltInTheme(name: string): boolean {
  return name in builtInThemes || name in legacyBuiltInThemeAliases;
}

/**
 * Get list of all built-in theme names.
 */
export function getBuiltInThemeNames(): string[] {
  return Object.keys(builtInThemes);
}

/**
 * Get the default theme name.
 */
export function getDefaultThemeName(): string {
  return 'aurora';
}
