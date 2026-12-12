# Site memory

<!-- site-memory/1 -->

What this site's agents (the engineer, its repairs, the designer and the maker) decided and learned, so a mistake fixed once stays fixed.
Every build, repair and design run reads it first. It is your file: edit, add or delete any line, and add sections of your own.
One line per entry: `- date · what — why: reason (from where)`.
An owner decision that relays your words reads `- date · intent — owner's words: "…" — examples, not rules: … — why: …`: your words kept verbatim, the intent in one sentence, and what you named only as an example.

## Owner decisions
- 2026-12-12 · 正式站和预览站的 Google 登录、Waffo 支付和产品 ID 只使用店铺 STO_58GUJQx5f7olZ7p3w3C9BG。主人已在 Waffo 后台删除 STO_6FmC4OIaFXEfPL7LKJRsHq 和 STO_5zRcHNg4arM2W6NQ4Ry0e7，禁止再引用这两个已删除的店铺 ID，也不要新建店铺。 — owner's words: "目前仅保留唯一店铺 STO_58GUJQx5f7olZ7p3w3C9BG。请记入站点规则/内存：接下来的接入 Google 登录、Waffo 支付及创建产品 ID（包括正式站和预览站）统一且仅使用 STO_58GUJQx5f7olZ7p3w3C9BG，禁止再引用那两个已删除的店铺 ID，也不要新建店铺。" — why: 主人确认后台只剩这一家店，后续接入不能再指向已删除店铺或另开新店。 (from dijiang:turn_0ed999d987a94e1796a1)
- 2026-12-12 · 正式站和预览站只用这一个 Waffo 店铺：STO_58GUJQx5f7olZ7p3w3C9BG。不要发现或新建别的店，也不要用 STO_6FmC4OIaFXEfPL7LKJRsHq 或 STO_5zRcHNg4arM2W6NQ4Ry0e7。正式环境若因未过审拒绝创建产品，就返回这个报错，不要另建新店。 — owner's words: "正式站（production）与预览站（preview）必须共用同一个 Waffo 店铺 ID：STO_58GUJQx5f7olZ7p3w3C9BG；禁止发现或新建其他店铺，禁止使用 STO_6FmC4OIaFXEfPL7LKJRsHq 或 STO_5zRcHNg4arM2W6NQ4Ry0e7。" (from dijiang:turn_f8f9b7c16fb94eed8caf)
- 2026-12-12 · 工具界面交互和本地视频 Whisper 转录以主人本地改好并推送到 GitHub eddyaipt/tiktok-transcript 的 main 为准。不要再改这个问题，不要为它改代码、修复或覆盖仓库。 — owner's words: "工具 UI 交互与本地视频 Whisper 转录问题已经直接在本地代码改好并自测通过（准备推送到 GitHub eddyaipt/tiktok-transcript 的 main 分支）。请停止继续修改这个问题，不要再运行任何改代码、修复或覆盖仓库的操作，后续以我修改并推送的代码为准。请你只做确认记录，不要触发任何新的修改或构建任务。" — why: 主人已在本地改好并自测通过，明确要求停止继续修改，后续以他推送的代码为准。 (from dijiang:turn_6313a55a35f94e32968f)

## Never do
_(none yet)_

## Product decisions
- 2026-12-11 · A TikTok transcript’s primary result is copyable plain text of the spoken words, with no timestamps. Copy plain text and Download TXT both use that text; SRT and VTT stay timed. — why: The owner asked to turn TikTok voiceover into copyable plain text. The result box and TXT download were previously timestamped. (from run_21a32730-0bd)
- 2026-12-11 · The entry-offer sentence “Entry offer: Get Creator — $9/month” is said once, on the recommended Creator monthly card. Other paid cards keep the button label “Get Creator — $9/month — Coming soon” and use a limit or a ste — why: Post-launch re-check found the same sentence five times on /pricing/. The owner decision still requires the entry price on every paid control, so only the repeated sentence was cut, not the button labels. (from run_71227ee1-d04)
- 2026-12-11 · Every paid pricing button leads with the entry offer “Get Creator — $9/month”, including yearly and the $19 pack. Sales stay paused, so those controls are not checkout links. — why: Conversion check step 4 required the entry price on every paid control. The contract entry offer is Creator at $9/month. (from run_ad3d8259-a12)

## Open issues
_(none yet)_

## Lessons
- 2026-12-12 · Waffo catalog calls on STO_58GUJQx5f7olZ7p3w3C9BG must sign with createPrivateKey and send only the base64 signature. Never put the PEM in a header. metadata is a String, storeId is a String, and the webhook field is eve — why: The catalog script failed with Headers.append on the PEM, and earlier queries failed when metadata was selected as an object or storeId was typed as ID. (from run_048224d1-226)
- 2026-12-11 · A “Last updated” line that is a direct child of main sits on the feature line at x=120. Put it inside ss-container so it starts at the same x=152 edge as the other blocks; grid-column: content does not move it. — why: On this site content-start and feature-start are the same line, so only the container gutter (32px) aligns the date with the six other blocks. (from run_7f4c2ec9-3c9)
- 2026-12-11 · First-screen extras beside Transcribe link (Paste, Try sample TikTok, Transcribe local file) are button.quiet: underlined text, no fill or border, min-height 44px and about 16px side padding. Only Transcribe link stays t — why: Post-launch re-check at 390 and 1440 treated two solid accents as too many, and quiet buttons with 1px padding or no underline as unreadable text. The shared quiet rule is what both widths use. (from run_09329396-77f)
- 2026-12-11 · The tool body is a one-column grid, so a primary button stretches to the tool width unless .tool button.primary is width: fit-content with justify-self: start. — why: At 1440px the not-ready “Paste a public TikTok link” control spanned about 1082px and read as a banner. Pinning it to the label left it a 270px button. (from run_1a9ef4d2-a25)
- 2026-12-08 · Tiktok Transcript 的首屏是深青场上的字幕条卡片，时间码列是签名；黄绿 #e2f26b 只给主按钮和当前行，不要改成白底营销标题。 — why: 竞品首屏都是大标题压空表单；本站赢在结果条本身就是工具。 (from run_f1b4d7b1-508-design)
