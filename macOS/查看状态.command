#!/bin/zsh
cd "${0:A:h:h}" || exit 1
export PATH="/opt/homebrew/opt/node@22/bin:/usr/local/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
nodebin=$(/usr/bin/plutil -extract ProgramArguments.0 raw -o - /Library/LaunchDaemons/com.sutady.moneybook.plist 2>/dev/null) || nodebin=node
echo '开关服务时如提示 Password，请输入 Mac 管理员密码，输入时不显示字符。'
"$nodebin" scripts/manage-macos-service.mjs status || { echo '操作未完成，请检查上面的提示。'; read -r; exit 1; }
echo '按回车退出'
read -r
