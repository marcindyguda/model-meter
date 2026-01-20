# Model Meter

Track your AI usage at a glance. Model Meter monitors session and weekly limits so you can focus on shipping code without the fear of hitting a rate limit.

## Features

- **Menu Bar Widget** - See usage at a glance without leaving your workflow
- **Multi-Provider Support** - Track Claude, OpenAI/ChatGPT, Cursor, and Gemini in one place
- **Automatic Authentication** - Reads session cookies from your browser (no API keys needed)
- **Usage Alerts** - Get notified when approaching rate limits
- **Quick Actions** - Jump to provider dashboards directly from the menu

## Supported Providers

| Provider | Data Source | Metrics |
|----------|-------------|---------|
| Claude | Browser cookies, Claude Code OAuth | Session usage, weekly limits, costs |
| OpenAI | ChatGPT cookies, Codex CLI | Rate limits per model (GPT-4o, o1, etc.) |
| Cursor | Browser cookies, Keychain | Plan usage, billing cycle |
| Gemini | OAuth credentials, AI Studio cookies | Quota usage, tier info |

## Installation

1. Install [Raycast](https://raycast.com)
2. Open Raycast and search for "Model Meter"
3. Install the extension
4. Log into your AI providers in your preferred browser

The extension automatically detects your sessions - no manual configuration required.

## Configuration

Open Raycast preferences to customize:

| Setting | Description |
|---------|-------------|
| Menu Bar Icon | Choose from sparkles, wand, lightbulb, chip, gauge, or bar chart |
| Show Info in Menu Bar | Display usage percentage next to the icon |
| Menu Bar Provider | Which provider's usage to show (or first connected) |
| Menu Bar Data | Session, weekly, monthly, or highest usage |
| Usage Display Mode | Show used % or remaining % |
| Browser for Cookies | Chrome, Safari, Arc, or Dia |
| Warning Threshold | Alert when usage exceeds this % (default: 80%) |
| Critical Threshold | Critical alert threshold (default: 95%) |
| Refresh Interval | How often to update data (1, 5, or 10 minutes) |

### Manual Token (Cursor)

If automatic cookie detection doesn't work for Cursor, you can manually provide the session token:

1. Open [cursor.com](https://cursor.com) in your browser
2. Open DevTools (F12) → Application → Cookies
3. Copy the `WorkosCursorSessionToken` value
4. Paste it in the extension preferences

## Development

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Run tests
npm test

# Run tests with coverage
npm run test:coverage

# Build for production
npm run build

# Lint code
npm run lint
```

## License

MIT
