# install-hooks.ps1
# Run once to install git hooks that block commits if tests fail.
# Usage: .\install-hooks.ps1

$hook = ".git\hooks\pre-commit"

Set-Content $hook @'
#!/bin/sh
echo "Running API tests before commit..."
npm test --silent
if [ $? -ne 0 ]; then
  echo ""
  echo "Tests failed. Commit blocked."
  echo "Fix the failing tests or run: git commit --no-verify"
  exit 1
fi
echo "All tests passed."
'@

# Make executable (needed for Git on Windows)
$fullPath = Resolve-Path $hook
& git config core.hooksPath .git/hooks
Write-Host "Pre-commit hook installed at $fullPath"
Write-Host "API tests will now run automatically before every commit."
Write-Host ""
Write-Host "To also run UI tests on commit, edit $hook and add: npm run test:ui"
