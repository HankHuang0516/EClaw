/* global window, document, fetch, history, IntersectionObserver */
/* 浪浪地圖照片審核（Hank 2026-12-13：「去增強中樞頁面的浪浪地圖, 要有照片給人工審核的介面, 我可以直接在中樞上面作業,
   舊的審核頁面可以移除」）。The hub server reaches the Stray Map App API for it (backend/aihankapps-hub-stray-map-review.js);
   this part shows the photos the automatic check or a moderator turned down, the ones waiting, the approved ones and the
   open content reports, and sends each decision. A decision whose answer did not arrive is never sent again by itself:
   the photo's state is read again first. Nothing is kept in the browser but the tab that was open. */
(function () {
  'use strict';

  const API = '/api/aihankapps/hub/stray-map/review';
  const LOGIN = '/portal/?return_to=%2FAiHankApps%2Fhub%2F%23app-stray-map';
  const PACE_MS = 600, BUSY_WAIT_MS = 20000, TOUCH_MS = 10 * 60000, SOON_MS = 48 * 3600000;
  const LOCALES = ['zh-TW', 'en', 'zh-CN', 'ja', 'ko'];
  const ROWS = [
    ['title', '照片審核', 'Photo review', '照片审核', '写真の審査', '사진 검토'],
    ['subtitle', '直接在這裡決定照片能不能出現在地圖上', 'Decide here whether a photo appears on the map', '直接在这里决定照片能不能出现在地图上', '写真を地図に載せるかどうかをここで決めます', '사진을 지도에 올릴지 여기서 결정합니다'],
    ['tab_rejected', '沒通過', 'Turned down', '没通过', '不承認', '미승인'],
    ['tab_pending', '待審', 'Waiting', '待审', '審査待ち', '검토 대기'],
    ['tab_approved', '已通過', 'Approved', '已通过', '承認済み', '승인됨'],
    ['tab_reports', '檢舉', 'Reports', '举报', '通報', '신고'],
    ['unknown', '待確認', 'Unknown', '待确认', '未確認', '확인 필요'],
    ['loading', '正在讀取…', 'Loading…', '正在读取…', '読み込み中…', '불러오는 중…'],
    ['rereading', '讀不到審核資料，正在重新讀取…', 'The review data could not be read; reading it again…', '读不到审核资料，正在重新读取…', '審査データを読めませんでした。読み直しています…', '검토 데이터를 읽지 못해 다시 읽는 중…'],
    ['notConnected', '中樞還沒接上浪浪地圖的審核，接上之前不能在這裡審核。', 'The hub is not connected to the Stray Map review yet, so nothing can be reviewed here.', '中枢还没接上浪浪地图的审核，接上之前不能在这里审核。', 'ハブはまだ浪浪地図の審査につながっていないため、ここでは審査できません。', '허브가 아직 유기동물 지도 검토에 연결되지 않아 여기서 검토할 수 없습니다.'],
    ['keyRefused', '浪浪地圖不接受中樞的簽章，要更新浪浪地圖 API 裡中樞的公鑰。', 'The Stray Map API does not accept the hub\'s signature; the hub\'s public key in the Stray Map API needs updating.', '浪浪地图不接受中枢的签名，要更新浪浪地图 API 里中枢的公钥。', '浪浪地図がハブの署名を受け付けません。浪浪地図 API にあるハブの公開鍵の更新が必要です。', '유기동물 지도가 허브의 서명을 받지 않습니다. 유기동물 지도 API에 있는 허브 공개 키를 갱신해야 합니다.'],
    ['signedOut', '登入已經過期。', 'Your sign-in has expired.', '登录已经过期。', 'ログインの有効期限が切れました。', '로그인이 만료되었습니다.'],
    ['refused', '管理中樞不接受這個請求：要用 EClaw 管理者帳號，在 eclawbot.com 的管理中樞頁面操作。', 'The hub refused this request: use an EClaw administrator account on the hub page at eclawbot.com.', '管理中枢不接受这个请求：要用 EClaw 管理员账号，在 eclawbot.com 的管理中枢页面操作。', 'ハブがこの要求を受け付けませんでした。eclawbot.com の管理ハブで EClaw 管理者アカウントを使ってください。', '허브가 이 요청을 거부했습니다. eclawbot.com 관리 허브에서 EClaw 관리자 계정으로 사용하세요.'],
    ['signIn', '重新登入', 'Sign in', '重新登录', 'ログイン', '로그인'],
    ['nextWaiting', '有 {n} 張照片在等自動審核，不用處理。', '{n} photos are waiting for the automatic check; nothing to do.', '有 {n} 张照片在等自动审核，不用处理。', '{n} 枚の写真が自動審査待ちです。対応は不要です。', '사진 {n}장이 자동 검토를 기다립니다. 처리할 필요는 없습니다.'],
    ['hintRejected', '沒通過的照片在判定 7 天後刪除，刪除前都能改成通過；自動判定可能誤判。', 'Turned-down photos are deleted 7 days after the decision and can be restored until then; the automatic check can be wrong.', '没通过的照片在判定 7 天后删除，删除前都能改成通过；自动判定可能误判。', '不承認の写真は判定の7日後に削除され、それまでは承認に変更できます。自動判定は誤ることがあります。', '미승인 사진은 판정 7일 후 삭제되며 그 전까지 승인으로 변경할 수 있습니다. 자동 판정은 틀릴 수 있습니다.'],
    ['nextNoneRejected', '目前沒有待審的照片或檢舉。沒通過的照片在刪除前都能到「沒通過」改成通過。', 'Nothing is waiting and no reports are open. Turned-down photos can be restored under "Turned down" until they are deleted.', '目前没有待审的照片或举报。没通过的照片在删除前都能到「没通过」改成通过。', '審査待ちの写真や未処理の通報はありません。不承認の写真は削除されるまで「不承認」で承認に変更できます。', '검토 대기 사진이나 처리할 신고가 없습니다. 미승인 사진은 삭제 전까지 "미승인"에서 승인으로 변경할 수 있습니다.'],
    ['nextReports', '有 {n} 件檢舉待處理。', '{n} reports are open.', '有 {n} 件举报待处理。', '未処理の通報が {n} 件あります。', '처리할 신고가 {n}건 있습니다.'],
    ['nextOverdue', '其中 {n} 件已超過期限。', '{n} of them are past due.', '其中 {n} 件已超过期限。', 'うち {n} 件は期限を過ぎています。', '그중 {n}건은 기한이 지났습니다.'],
    ['nextNone', '目前沒有要處理的照片或檢舉。', 'There is nothing to review right now.', '目前没有要处理的照片或举报。', '今のところ審査する写真や通報はありません。', '지금은 검토할 사진이나 신고가 없습니다.'],
    ['unattached', '另有 {n} 張照片上傳後沒有建立紀錄，不會出現在地圖上，不用審。', '{n} more photos were uploaded for records that were never created; they appear on no map and need no review.', '另有 {n} 张照片上传后没有建立记录，不会出现在地图上，不用审。', 'ほかに記録が作られなかった写真が {n} 枚あります。地図には表示されないので審査は不要です。', '기록이 만들어지지 않은 사진 {n}장은 지도에 나오지 않아 검토하지 않아도 됩니다.'],
    ['empty_rejected', '沒有沒通過的照片。', 'No photos were turned down.', '没有没通过的照片。', '不承認の写真はありません。', '미승인 사진이 없습니다.'],
    ['empty_pending', '沒有等待審核的照片。', 'No photos are waiting.', '没有等待审核的照片。', '審査待ちの写真はありません。', '검토 대기 중인 사진이 없습니다.'],
    ['empty_approved', '還沒有通過的照片。', 'No photos are approved yet.', '还没有通过的照片。', '承認済みの写真はまだありません。', '아직 승인된 사진이 없습니다.'],
    ['empty_reports', '目前沒有待處理的檢舉。', 'No reports are open.', '目前没有待处理的举报。', '未処理の通報はありません。', '처리할 신고가 없습니다.'],
    ['resolved', '已處理 {n} 件。', '{n} handled.', '已处理 {n} 件。', '処理済み {n} 件。', '처리 완료 {n}건.'],
    ['end', '這一類已經全部列出。', 'That is all of them.', '这一类已经全部列出。', 'これで全部です。', '모두 표시했습니다.'],
    ['more', '載入下一批', 'Load the next batch', '载入下一批', '次を読み込む', '다음 묶음 불러오기'],
    ['autoAdult', '自動判定疑似色情（{label} {pct}%）', 'The automatic check found it possibly sexual ({label} {pct}%)', '自动判定疑似色情（{label} {pct}%）', '自動判定で性的な内容の疑い（{label} {pct}%）', '자동 판정: 선정적 내용 의심({label} {pct}%)'],
    ['autoHeld', '疑似色情，等 Mac 判斷（{label} {pct}%）・上傳於 {time}', 'Possibly sexual, waiting for the Mac to judge ({label} {pct}%) · uploaded {time}', '疑似色情，等 Mac 判断（{label} {pct}%）・上传于 {time}', '性的な内容の疑い、Mac の判定待ち（{label} {pct}%）・{time} にアップロード', '선정적 내용 의심, Mac 판정 대기({label} {pct}%) · {time} 업로드'],
    // Decided by the Mac worker (tools/stray-map-photo-worker), with its one-line reason.
    ['macApproved', 'Mac 判斷沒有色情・{time}', 'The Mac found nothing sexual · {time}', 'Mac 判断没有色情・{time}', 'Mac の判定：性的な内容なし・{time}', 'Mac 판정: 선정적 내용 없음 · {time}'],
    ['macRejected', 'Mac 判斷是色情', 'The Mac judged it sexual', 'Mac 判断是色情', 'Mac の判定：性的な内容あり', 'Mac 판정: 선정적 내용'],
    ['macNote', 'Mac：{note}', 'Mac: {note}', 'Mac：{note}', 'Mac：{note}', 'Mac: {note}'],
    ['autoFailed', '自動檢查讀不到這張照片', 'The automatic check could not read this photo', '自动检查读不到这张照片', '自動チェックでこの写真を読み込めませんでした', '자동 검사가 이 사진을 읽지 못했습니다'],
    ['autoOther', '自動判定沒通過', 'Turned down by the automatic check', '自动判定没通过', '自動判定で不承認', '자동 판정으로 미승인'],
    ['byModerator', '人工判定沒通過', 'Turned down by a moderator', '人工判定没通过', '手動判定で不承認', '수동 판정으로 미승인'],
    ['byNobody', '沒通過', 'Turned down', '没通过', '不承認', '미승인'],
    ['reasonNote', '原因：{note}', 'Reason: {note}', '原因：{note}', '理由：{note}', '사유: {note}'],
    ['scorePorn', '色情', 'sexual', '色情', '性的', '선정적'],
    ['scoreHentai', '色情插畫', 'sexual drawing', '色情插画', '性的なイラスト', '선정적 그림'],
    ['scoreSexy', '性感', 'suggestive', '性感', '扇情的', '자극적'],
    ['waitingSince', '等待審核・上傳於 {time}', 'Waiting · uploaded {time}', '等待审核・上传于 {time}', '審査待ち・{time} にアップロード', '검토 대기 · {time} 업로드'],
    ['approvedAt', '已通過・{time}', 'Approved · {time}', '已通过・{time}', '承認済み・{time}', '승인됨 · {time}'],
    ['deletesAt', '{time} 刪除照片', 'The photo is deleted on {time}', '{time} 删除照片', '{time} に写真を削除', '{time}에 사진 삭제'],
    ['imageDeleted', '照片已刪除', 'The photo was deleted', '照片已删除', '写真は削除済みです', '사진이 삭제되었습니다'],
    ['recordRemoved', '紀錄已刪除', 'The record was removed', '记录已删除', '記録は削除済みです', '기록이 삭제되었습니다'],
    ['notAttached', '沒有附在紀錄上', 'Not on a record', '没有附在记录上', '記録に付いていません', '기록에 연결되지 않음'],
    ['appeal', '發布者申訴：「{text}」', 'The poster appealed: "{text}"', '发布者申诉：「{text}」', '投稿者の申し立て：「{text}」', '게시자 이의 제기: "{text}"'],
    ['appealPlain', '發布者提出申訴', 'The poster appealed', '发布者提出申诉', '投稿者が申し立てました', '게시자가 이의를 제기했습니다'],
    ['openReports', '有 {n} 件檢舉', '{n} open reports', '有 {n} 件举报', '通報 {n} 件', '신고 {n}건'],
    ['broken', '照片讀不到', 'The photo cannot be loaded', '照片读不到', '写真を読み込めません', '사진을 불러올 수 없음'],
    ['zoom', '放大看這張照片', 'View this photo larger', '放大看这张照片', 'この写真を拡大', '이 사진 크게 보기'],
    ['restore', '改成通過', 'Restore', '改成通过', '承認に変更', '승인으로 변경'],
    ['approve', '通過', 'Approve', '通过', '承認', '승인'],
    ['reject', '不通過', 'Turn down', '不通过', '不承認', '미승인'],
    ['hide', '隱藏', 'Hide', '隐藏', '非表示', '숨기기'],
    ['acceptAppeal', '接受申訴', 'Accept the appeal', '接受申诉', '申し立てを認める', '이의 제기 수락'],
    ['keepRejected', '維持不通過', 'Keep it turned down', '维持不通过', '不承認のままにする', '미승인 유지'],
    ['dismiss', '沒問題，結案', 'Nothing wrong, close it', '没问题，结案', '問題なし、終了', '문제없음, 종결'],
    ['remove', '移除內容', 'Remove the content', '移除内容', '内容を削除', '내용 삭제'],
    ['remove_and_ban', '移除並停權', 'Remove and ban', '移除并停权', '削除して利用停止', '삭제 후 이용 정지'],
    ['confirmBan', '確定移除並停權', 'Yes, remove and ban', '确定移除并停权', '削除して利用停止する', '삭제 후 이용 정지 확정'],
    ['cancel', '取消', 'Cancel', '取消', 'キャンセル', '취소'],
    ['pickReason', '選一個原因：', 'Pick a reason:', '选一个原因：', '理由を選んでください：', '사유를 고르세요:'],
    ['pick', '選取這張', 'Select this photo', '选取这张', 'この写真を選択', '이 사진 선택'],
    ['selectAll', '全選這頁看得到的照片', 'Select every photo shown', '全选这页看得到的照片', '表示中の写真をすべて選択', '보이는 사진 모두 선택'],
    ['selectNone', '取消選取', 'Clear the selection', '取消选取', '選択を解除', '선택 해제'],
    ['selected', '已選 {n} 張', '{n} selected', '已选 {n} 张', '{n} 枚選択中', '{n}장 선택됨'],
    ['bulk_restore', '把 {n} 張改成通過', 'Restore {n}', '把 {n} 张改成通过', '{n} 枚を承認に変更', '{n}장 승인으로 변경'],
    ['bulk_approve', '通過 {n} 張', 'Approve {n}', '通过 {n} 张', '{n} 枚を承認', '{n}장 승인'],
    ['bulkRunning', '正在處理 {i}／{n}…', 'Working on {i} of {n}…', '正在处理 {i}／{n}…', '{n} 枚中 {i} 枚目を処理中…', '{n}장 중 {i}번째 처리 중…'],
    ['bulkDone', '完成 {ok} 張。', '{ok} done.', '完成 {ok} 张。', '{ok} 枚完了しました。', '{ok}장 완료했습니다.'],
    ['bulkPartial', '完成 {ok} 張，{bad} 張沒有完成（原因寫在各張照片上）。', '{ok} done, {bad} not done (each photo says why).', '完成 {ok} 张，{bad} 张没有完成（原因写在各张照片上）。', '{ok} 枚完了、{bad} 枚は未完了です（理由は各写真に表示）。', '{ok}장 완료, {bad}장 미완료(사유는 각 사진에 표시).'],
    ['busyWait', '送出得太快，稍等一下會自動送出。', 'Sent too fast; it goes out by itself in a moment.', '送出得太快，稍等一下会自动送出。', '送信が速すぎました。少し待つと自動で送信します。', '너무 빨리 보냈습니다. 잠시 후 자동으로 보냅니다.'],
    ['checking', '結果待確認，正在確認…', 'Checking whether it went through…', '结果待确认，正在确认…', '結果を確認しています…', '결과를 확인하는 중…'],
    ['notDone', '沒有完成，這張還在這裡。', 'It did not go through; the photo is still here.', '没有完成，这张还在这里。', '完了しませんでした。写真はそのままです。', '완료되지 않았습니다. 사진은 그대로입니다.'],
    ['cannotImageDeleted', '照片已刪除，不能改成通過。', 'The photo was deleted and cannot be restored.', '照片已删除，不能改成通过。', '写真は削除済みのため承認に変更できません。', '사진이 삭제되어 승인으로 변경할 수 없습니다.'],
    ['cannotRecordRemoved', '紀錄已刪除，不能改成通過。', 'The record was removed, so the photo cannot be restored.', '记录已删除，不能改成通过。', '記録が削除済みのため承認に変更できません。', '기록이 삭제되어 승인으로 변경할 수 없습니다.'],
    ['cannotUnattached', '這張照片沒有附在紀錄上，不能改成通過。', 'This photo is not on a record, so it cannot be restored.', '这张照片没有附在记录上，不能改成通过。', 'この写真は記録に付いていないため承認に変更できません。', '이 사진은 기록에 연결되어 있지 않아 승인으로 변경할 수 없습니다.'],
    ['cannotBroken','照片讀不到，看到照片之後才能通過。', 'The photo cannot be loaded; it can be approved once it shows.', '照片读不到，看到照片之后才能通过。', '写真を読み込めません。表示されてから承認できます。', '사진을 불러올 수 없습니다. 사진이 보인 뒤 승인할 수 있습니다.'],
    ['done_restore', '已改成通過，地圖上會再顯示這張照片。', 'Restored; the photo shows on the map again.', '已改成通过，地图上会再显示这张照片。', '承認に変更しました。写真が再び地図に表示されます。', '승인으로 변경했습니다. 사진이 다시 지도에 표시됩니다.'],
    ['done_approve', '已通過，地圖上會顯示這張照片。', 'Approved; the photo shows on the map.', '已通过，地图上会显示这张照片。', '承認しました。写真が地図に表示されます。', '승인했습니다. 사진이 지도에 표시됩니다.'],
    ['done_reject', '已設為不通過，7 天後刪除照片。', 'Turned down; the photo is deleted in 7 days.', '已设为不通过，7 天后删除照片。', '不承認にしました。写真は7日後に削除されます。', '미승인으로 처리했습니다. 사진은 7일 후 삭제됩니다.'],
    ['done_hide', '已隱藏，7 天後刪除照片。', 'Hidden; the photo is deleted in 7 days.', '已隐藏，7 天后删除照片。', '非表示にしました。写真は7日後に削除されます。', '숨겼습니다. 사진은 7일 후 삭제됩니다.'],
    ['done_appealReject', '已維持不通過。', 'Kept turned down.', '已维持不通过。', '不承認のままにしました。', '미승인을 유지했습니다.'],
    ['done_dismiss', '已結案。', 'Closed.', '已结案。', '終了しました。', '종결했습니다.'],
    ['done_remove', '已移除內容。', 'The content was removed.', '已移除内容。', '内容を削除しました。', '내용을 삭제했습니다.'],
    ['done_remove_and_ban', '已移除內容並停權。', 'The content was removed and the poster banned.', '已移除内容并停权。', '内容を削除し、利用を停止しました。', '내용을 삭제하고 이용을 정지했습니다.'],
    ['handled', '這筆已經處理過了，已從清單拿掉。', 'This one was already handled and has left the list.', '这笔已经处理过了，已从清单拿掉。', 'これはすでに処理済みのため、一覧から外しました。', '이미 처리된 항목이라 목록에서 뺐습니다.'],
    ['missing', '找不到這筆，已從清單拿掉。', 'This one no longer exists and has left the list.', '找不到这笔，已从清单拿掉。', '見つからないため、一覧から外しました。', '찾을 수 없어 목록에서 뺐습니다.'],
    ['storageMismatch', '照片存放的地方和浪浪地圖目前用的不一樣，這張不能在這裡處理。', 'The photo is stored somewhere the Stray Map API no longer uses; it cannot be handled here.', '照片存放的地方和浪浪地图目前用的不一样，这张不能在这里处理。', '写真の保存先が現在の設定と異なるため、ここでは処理できません。', '사진 저장 위치가 현재 설정과 달라 여기서 처리할 수 없습니다.'],
    ['invalid', '送出的內容不完整，這筆沒有處理。', 'What was sent was incomplete; nothing was done.', '送出的内容不完整，这笔没有处理。', '送信内容が不完全なため処理していません。', '보낸 내용이 불완전해 처리하지 않았습니다.'],
    ['r_not_animal', '不是動物照片', 'Not an animal photo', '不是动物照片', '動物の写真ではない', '동물 사진이 아님'],
    ['r_blurry', '照片看不清楚', 'Too unclear to see', '照片看不清楚', '写真が不鮮明', '사진이 흐림'],
    ['r_duplicate', '重複的照片', 'Duplicate photo', '重复的照片', '重複した写真', '중복 사진'],
    ['r_personal', '有個人資料', 'Shows personal information', '有个人资料', '個人情報が写っている', '개인정보가 보임'],
    ['r_indecent', '不雅或暴力內容', 'Indecent or violent', '不雅或暴力内容', 'わいせつ・暴力的', '음란·폭력적'],
    ['r_unrelated', '廣告或無關內容', 'Advertising or unrelated', '广告或无关内容', '広告・無関係な内容', '광고·무관한 내용'],
    ['why_spam', '垃圾內容', 'Spam', '垃圾内容', 'スパム', '스팸'],
    ['why_obscene', '不雅內容', 'Obscene', '不雅内容', 'わいせつ', '음란물'],
    ['why_abuse', '騷擾／虐待', 'Harassment or abuse', '骚扰／虐待', '嫌がらせ・虐待', '괴롭힘·학대'],
    ['why_threat', '威脅', 'Threat', '威胁', '脅迫', '위협'],
    ['why_hate', '仇恨內容', 'Hate', '仇恨内容', 'ヘイト', '혐오'],
    ['why_unsafe_location', '危險位置', 'Unsafe location', '危险位置', '危険な場所', '위험한 위치'],
    ['why_incorrect', '資訊不正確', 'Incorrect', '信息不正确', '不正確な情報', '부정확한 정보'],
    ['why_privacy', '隱私問題', 'Privacy', '隐私问题', 'プライバシー', '개인정보'],
    ['why_other', '其他', 'Other', '其他', 'その他', '기타'],
    ['target_animal', '紀錄', 'record', '记录', '記録', '기록'],
    ['target_photo', '照片', 'photo', '照片', '写真', '사진'],
    ['target_comment', '留言', 'comment', '留言', 'コメント', '댓글'],
    ['reportLine', '檢舉「{why}」・{target}', 'Report "{why}" · {target}', '举报「{why}」・{target}', '通報「{why}」・{target}', '신고 "{why}" · {target}'],
    ['reportTimes', '{created} 收到・{due} 前處理', 'Received {created} · due {due}', '{created} 收到・{due} 前处理', '{created} 受付・{due} までに対応', '{created} 접수 · {due}까지 처리'],
    ['overdue', '已超過期限', 'Past due', '已超过期限', '期限切れ', '기한 지남'],
    ['contentRemoved', '內容已移除', 'Content removed', '内容已移除', '内容は削除済み', '내용 삭제됨'],
    ['authorBanned', '發布者已停權', 'Poster banned', '发布者已停权', '投稿者は利用停止済み', '게시자 이용 정지됨'],
    ['type_cat', '貓', 'Cat', '猫', '猫', '고양이'], ['type_dog', '狗', 'Dog', '狗', '犬', '개'],
    ['type_bird', '鳥', 'Bird', '鸟', '鳥', '새'], ['type_rabbit', '兔', 'Rabbit', '兔', 'ウサギ', '토끼'],
    ['close', '關閉', 'Close', '关闭', '閉じる', '닫기'],
    ['prev', '上一張', 'Previous', '上一张', '前へ', '이전'],
    ['next', '下一張', 'Next', '下一张', '次へ', '다음'],
    ['nth', '第 {i}／{n} 張', '{i} of {n}', '第 {i}／{n} 张', '{n} 枚中 {i} 枚目', '{n}장 중 {i}번째'],
    // In the larger view, on the photo that took the place of the one just decided.
    ['boxDone_restore', '上一張已改成通過。', 'The previous photo was restored.', '上一张已改成通过。', '前の写真を承認に変更しました。', '이전 사진을 승인으로 변경했습니다.'],
    ['boxDone_approve', '上一張已通過。', 'The previous photo was approved.', '上一张已通过。', '前の写真を承認しました。', '이전 사진을 승인했습니다.'],
    ['boxDone_reject', '上一張已設為不通過。', 'The previous photo was turned down.', '上一张已设为不通过。', '前の写真を不承認にしました。', '이전 사진을 미승인으로 처리했습니다.'],
    ['boxDone_hide', '上一張已隱藏。', 'The previous photo was hidden.', '上一张已隐藏。', '前の写真を非表示にしました。', '이전 사진을 숨겼습니다.'],
    ['boxDone_gone', '上一張已經處理過了，已從清單拿掉。', 'The previous photo was already handled and has left the list.', '上一张已经处理过了，已从清单拿掉。', '前の写真はすでに処理済みのため、一覧から外しました。', '이전 사진은 이미 처리되어 목록에서 뺐습니다.'],
    ['boxDone_missing', '找不到上一張，已從清單拿掉。', 'The previous photo no longer exists and has left the list.', '找不到上一张，已从清单拿掉。', '前の写真が見つからないため、一覧から外しました。', '이전 사진을 찾을 수 없어 목록에서 뺐습니다.']
  ];
  const PHOTO_REASONS = ['r_not_animal', 'r_blurry', 'r_duplicate', 'r_personal', 'r_indecent', 'r_unrelated'];
  const REPORT_REASONS = ['why_spam', 'why_obscene', 'why_abuse', 'why_threat', 'why_hate', 'why_unsafe_location', 'why_incorrect', 'why_privacy', 'why_other'];
  const TABS = ['rejected', 'pending', 'approved', 'reports'];
  // The App API's reason for a photo its automatic check was unsure about; it stays pending for a person (2026-12-13).
  const HELD_REASON = 'adult_content_uncertain';
  const STOPS = ['signedOut', 'refused', 'notConnected', 'keyRefused'];
  // Controls whose press sends a decision, or takes the last step before one.
  const DECIDING = ['act', 'why', 'ban', 'bulk'];
  const messages = Object.fromEntries(LOCALES.map((locale, i) => [locale, Object.fromEntries(ROWS.map(r => [r[0], r[i + 1]]))]));
  function language() {
    const lang = (document.documentElement.lang || 'zh-Hant').toLowerCase();
    return /^zh-(cn|hans|sg)/.test(lang) ? 'zh-CN' : /^zh/.test(lang) ? 'zh-TW' : LOCALES.find(l => l === lang.split('-')[0]) || 'en';
  }
  const t = (key, vars) => String(messages[language()][key] || messages.en[key] || key).replace(/\{(\w+)\}/g, (all, name) => vars && vars[name] != null ? vars[name] : all);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString(language()) : t('unknown');
  const when = iso => iso ? new Date(iso).toLocaleString(language(), { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const openAppeal = row => !!(row.appeal && (row.appeal.status === 'open' || row.appeal.status === 'reviewing'));

  let current = null, lastTab = null;

  function mount(host) {
    if (current) current.destroy();
    const st = {
      tab: lastTab, counts: null, reportCounts: null, rows: [], fetched: 0, removed: 0, hasNext: false,
      state: 'loading', retry: 0, timer: 0, seq: 0, loadingMore: false, choosing: false, reportsRead: false, boxNote: null,
      img: new Map(), msg: new Map(), busy: new Set(), selected: new Set(), reason: null, bulk: null, box: null, notice: '', touched: 0,
    };
    const box = document.createElement('div');
    box.className = 'smr-box';
    box.hidden = true;
    box.tabIndex = -1;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    document.body.appendChild(box);
    let io = null, focusAfter = null, shownId = null;
    const self = { destroy, reviewing };
    current = self;
    const alive = () => current === self && host.isConnected;
    const touch = () => { st.touched = Date.now(); };
    const rowOf = id => st.rows.find(row => row.id === id);

    async function call(path, options) {
      const response = await fetch(API + path, Object.assign({ credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } }, options));
      let body = null;
      try { body = await response.json(); } catch (_) { body = null; }
      return { status: response.status, body: body || {} };
    }
    // The states that stop the panel: signed out, refused by the hub, no key, a key the App API refuses. Anything else is
    // read again.
    function stopping(res) {
      if (res.status === 401) st.state = 'signedOut';
      else if (res.status === 403) st.state = 'refused';
      else if (res.status === 503 && res.body.error === 'REVIEW_NOT_CONNECTED') st.state = 'notConnected';
      else if (res.body.error === 'REVIEW_KEY_REFUSED') st.state = 'keyRefused';
      else return false;
      return true;
    }
    function readAgain(fn) {
      st.state = 'retrying';
      clearTimeout(st.timer);
      st.timer = setTimeout(() => { if (alive()) fn(); }, Math.min(30000, 2000 * Math.pow(2, st.retry++)));
      paint();
    }

    async function loadReports() {
      try {
        const res = await call('/reports');
        if (!alive()) return null;
        if (res.status === 200 && res.body.success) { st.reportCounts = res.body.counts; return res.body.rows || []; }
        if (stopping(res)) paint();
      } catch (_) { /* counted as unknown; the tab reads again when opened */ }
      return null;
    }
    // Reads the open tab from the start (more=false) or its next batch. A decision made here takes its photo out of the
    // tab, so the next batch starts that many photos earlier.
    async function load(more) {
      const seq = ++st.seq, tab = st.tab;
      if (more) st.loadingMore = true;
      try {
        let rows, hasNext = false;
        if (tab === 'reports') {
          rows = await loadReports();
          if (seq !== st.seq || !alive() || STOPS.includes(st.state)) return;
          if (!rows) return readAgain(() => load(false));
        } else {
          const offset = more ? Math.max(0, st.fetched - st.removed) : 0;
          const res = await call('/photos?status=' + tab + '&offset=' + offset);
          if (seq !== st.seq || !alive()) return;
          if (stopping(res)) return paint();
          if (res.status !== 200 || !res.body.success) return readAgain(() => load(more));
          st.counts = res.body.counts;
          rows = res.body.rows || [];
          hasNext = !!res.body.hasNext;
        }
        st.retry = 0;
        st.state = 'ready';
        if (more) {
          const seen = new Set(st.rows.map(row => row.id));
          st.rows = st.rows.concat(rows.filter(row => !seen.has(row.id)));
          st.fetched = Math.max(0, st.fetched - st.removed) + rows.length;
        } else {
          st.rows = rows;
          st.fetched = rows.length;
          st.selected.clear();
          st.msg.clear();
        }
        st.removed = 0;
        st.hasNext = hasNext;
        paint();
        choose();
      } catch (_) {
        if (seq === st.seq && alive()) readAgain(() => load(more));
      } finally { if (seq === st.seq) st.loadingMore = false; }
    }
    function start() {
      paint();
      if (st.tab === 'reports') return load(false);
      if (!st.tab) { st.tab = 'pending'; st.choosing = true; }
      const first = load(false);
      loadReports().then(() => {
        st.reportsRead = true;
        if (alive() && st.state === 'ready' && st.tab !== 'reports') paint();
        choose();
      });
      return first;
    }
    // First visit: waiting photos first, then open reports, otherwise the turned-down photos. Decided once the waiting
    // photos and the reports have been read (however many times that took); a tab chosen by hand meanwhile wins.
    function choose() {
      if (!st.choosing || !alive() || st.tab !== 'pending' || st.state !== 'ready' || !st.counts || !st.reportsRead) return;
      st.choosing = false;
      if (st.counts.waiting !== 0) { lastTab = 'pending'; return; }
      const r = st.reportCounts || {};
      switchTab((r.open || 0) + (r.reviewing || 0) > 0 ? 'reports' : 'rejected', true);
    }
    function switchTab(tab, quiet) {
      if (!TABS.includes(tab) || tab === st.tab || st.bulk) return;
      clearTimeout(st.timer);
      st.retry = 0;
      st.choosing = false;
      st.tab = lastTab = tab;
      st.rows = []; st.fetched = 0; st.removed = 0; st.hasNext = false; st.reason = null; st.notice = '';
      st.selected.clear(); st.msg.clear();
      st.state = 'loading';
      if (!quiet) focusAfter = '[data-smr="tab"][data-tab="' + tab + '"]';
      paint();
      load(false);
    }

    // ---- decisions ----
    const PATHS = { appealReject: row => '/appeals/' + row.appeal.id + '/decision' };
    function pathFor(row, action) {
      if (PATHS[action]) return PATHS[action](row);
      return (st.tab === 'reports' ? '/reports/' : '/photos/') + row.id + '/decision';
    }
    // Sends one decision. 429 means it was not carried out, so it goes out again by itself after a wait; any answer
    // that does not say what happened is checked by reading the list again, never by sending it again.
    async function decide(row, action, note) {
      touch();
      st.busy.add(row.id);
      st.msg.delete(row.id);
      st.reason = null;
      // The line about the last decision is not left over the next one (in a run of several, the run says its own).
      if (!st.bulk) st.notice = '';
      paint();
      const body = JSON.stringify({ action: action === 'appealReject' ? 'reject' : action, ...(note ? { note } : {}) });
      for (;;) {
        let res;
        try { res = await call(pathFor(row, action), { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body }); } catch (_) { res = { status: 0, body: {} }; }
        if (!alive()) return false;
        if (res.status === 429) { st.msg.set(row.id, { kind: 'info', text: t('busyWait') }); paint(); await sleep(BUSY_WAIT_MS); if (!alive()) return false; continue; }
        if (res.status === 200 && res.body.success) { st.busy.delete(row.id); done(row, action); return true; }
        if (stopping(res)) { st.busy.delete(row.id); paint(); return false; }
        if (res.body.error === 'REVIEW_DECLINED') { st.busy.delete(row.id); declined(row, action, res.body.reason); return false; }
        if (res.status === 400) { st.busy.delete(row.id); st.msg.set(row.id, { kind: 'error', text: t('invalid') }); paint(); return false; }
        return confirm(row, action);
      }
    }
    // Is the photo (or report) still where it was? Read until it is found or the list runs out.
    async function stillThere(row, action) {
      if (st.tab === 'reports') {
        const res = await call('/reports');
        if (res.status !== 200 || !res.body.success) throw new Error('unread');
        return (res.body.rows || []).some(r => r.id === row.id);
      }
      for (let offset = 0; offset <= st.fetched + 50; offset += 50) {
        const res = await call('/photos?status=' + st.tab + '&offset=' + offset);
        if (res.status !== 200 || !res.body.success) throw new Error('unread');
        const hit = (res.body.rows || []).find(r => r.id === row.id);
        if (hit) return action === 'appealReject' ? openAppeal(hit) : true;
        if (!res.body.hasNext) return false;
      }
      return false;
    }
    async function confirm(row, action) {
      st.msg.set(row.id, { kind: 'info', text: t('checking') });
      paint();
      for (let attempt = 0; ; attempt++) {
        try {
          const there = await stillThere(row, action);
          if (!alive()) return false;
          st.busy.delete(row.id);
          if (there) { st.msg.set(row.id, { kind: 'error', text: t('notDone') }); paint(); return false; }
          done(row, action);
          return true;
        } catch (_) {
          if (!alive()) return false;
          await sleep(Math.min(30000, 2000 * Math.pow(2, attempt)));
        }
      }
    }
    // `note`: what the larger view says on the photo that takes this one's place, when this one was the photo shown.
    function drop(row, note) {
      const i = st.rows.indexOf(row);
      if (i < 0) return;
      const shown = st.box === i;
      st.rows.splice(i, 1);
      st.removed++;
      st.selected.delete(row.id);
      st.msg.delete(row.id);
      if (st.box !== null) {
        if (!st.rows.length) closeBox();
        else {
          // A photo decided after the view moved on (the answer came late) does not move the view to another photo.
          if (i < st.box) st.box--;
          st.box = Math.min(st.box, st.rows.length - 1);
          if (shown && note) st.boxNote = { id: st.rows[st.box].id, key: note };
        }
      }
      // While several go at once the focus stays put until the run ends, instead of hopping from photo to photo.
      const next = st.rows[i] || st.rows[i - 1];
      if (!st.bulk) focusAfter = next ? '[data-smr="open"][data-id="' + next.id + '"]' : '#smr-title';
    }
    const MOVES = {
      restore: ['rejected', 'approved'], approve: ['waiting', 'approved'], reject: ['waiting', 'rejected'], hide: ['approved', 'rejected'],
    };
    function done(row, action) {
      const c = st.counts, move = MOVES[action];
      if (c && move) { if (Number.isSafeInteger(c[move[0]])) c[move[0]] = Math.max(0, c[move[0]] - 1); if (Number.isSafeInteger(c[move[1]])) c[move[1]]++; }
      const r = st.reportCounts;
      if (r && st.tab === 'reports') {
        const key = row.status === 'reviewing' ? 'reviewing' : 'open';
        if (Number.isSafeInteger(r[key])) r[key] = Math.max(0, r[key] - 1);
        if (Number.isSafeInteger(r.resolved)) r.resolved++;
        if (row.overdue && Number.isSafeInteger(r.overdue)) r.overdue = Math.max(0, r.overdue - 1);
      }
      st.notice = t('done_' + action);
      if (action === 'appealReject') { row.appeal = Object.assign({}, row.appeal, { status: 'rejected' }); st.msg.set(row.id, { kind: 'ok', text: t('done_appealReject') }); } else drop(row, 'boxDone_' + action);
      if (!st.bulk) paint();
    }
    function declined(row, action, reason) {
      if (reason === 'photo_image_deleted') { row.imageDeleted = true; st.msg.set(row.id, { kind: 'error', text: t('cannotImageDeleted') }); } else if (reason === 'photo_record_removed') { row.recordRemoved = true; st.msg.set(row.id, { kind: 'error', text: t('cannotRecordRemoved') }); } else if (reason === 'storage_provider_mismatch') st.msg.set(row.id, { kind: 'error', text: t('storageMismatch') });
      else if (reason === 'validation_error') st.msg.set(row.id, { kind: 'error', text: t('invalid') });
      else if (action === 'appealReject') { row.appeal = null; st.msg.set(row.id, { kind: 'info', text: t('handled') }); } else { const gone = /not_found$/.test(reason || ''); st.notice = t(gone ? 'missing' : 'handled'); drop(row, gone ? 'boxDone_missing' : 'boxDone_gone'); }
      if (!st.bulk) paint();
    }
    function act(row, action) {
      if (!row || st.busy.has(row.id) || st.bulk) return;
      if (action === 'reject' || action === 'hide' || action === 'appealReject' || action === 'remove' || action === 'remove_and_ban') {
        st.reason = { id: row.id, action, note: null };
        st.notice = '';
        focusAfter = '[data-smr="why"][data-id="' + row.id + '"]';
        return paint();
      }
      decide(row, action, action === 'restore' && openAppeal(row) ? t('acceptAppeal') : undefined);
    }
    function why(row, note) {
      if (!row || !st.reason || st.reason.id !== row.id) return;
      // Removing and banning asks once more; the focus waits on 取消, so a key pressed twice bans no one.
      if (st.reason.action === 'remove_and_ban') { st.reason.note = note; focusAfter = '[data-smr="cancel"][data-id="' + row.id + '"]'; return paint(); }
      decide(row, st.reason.action, note);
    }
    async function bulk(action) {
      const ids = st.rows.filter(row => st.selected.has(row.id) && actionable(row, action)).map(row => row.id);
      if (!ids.length || st.bulk) return;
      touch();
      st.bulk = { action, total: ids.length, at: 0, ok: 0, bad: 0 };
      st.notice = '';
      paint();
      for (const id of ids) {
        const row = rowOf(id);
        st.bulk.at++;
        if (row) { if (await decide(row, action)) st.bulk.ok++; else st.bulk.bad++; } else st.bulk.bad++;
        if (!alive()) return;
        if (STOPS.includes(st.state)) { st.bulk.bad += st.bulk.total - st.bulk.at; break; }
        paint();
        await sleep(PACE_MS);
        if (!alive()) return;
      }
      st.notice = t(st.bulk.bad ? 'bulkPartial' : 'bulkDone', { ok: st.bulk.ok, bad: st.bulk.bad });
      st.bulk = null;
      st.selected.clear();
      // The bar the run was started from is gone: the focus goes under the line that says how it went.
      focusAfter = st.rows.length ? '[data-smr="all"]' : '#smr-title';
      paint();
    }

    // A photo can be approved or restored only once it has been seen here.
    function blocker(row, action) {
      if (action === 'restore') {
        if (row.imageDeleted) return 'cannotImageDeleted';
        if (!row.attached) return 'cannotUnattached';
        if (row.recordRemoved) return 'cannotRecordRemoved';
      }
      if ((action === 'restore' || action === 'approve') && st.img.get(row.id) !== 'ok') return 'cannotBroken';
      return null;
    }
    const actionable = (row, action) => !blocker(row, action) && !st.busy.has(row.id);

    // ---- painting ----
    // The highest of the three adult scores the automatic check gave, as the line names it.
    function topScore(row) {
      const s = row.autoScores || {};
      const top = [['porn', 'scorePorn'], ['hentai', 'scoreHentai'], ['sexy', 'scoreSexy']].filter(p => typeof s[p[0]] === 'number').sort((a, b) => s[b[0]] - s[a[0]])[0];
      return top ? { label: t(top[1]), pct: Math.round(s[top[0]] * 100) } : null;
    }
    function verdict(row) {
      if (st.tab === 'pending') {
        // adult_content_uncertain (2026-12-13): the automatic check found the photo possibly sexual and left it for the
        // Mac worker, which decides it within minutes.
        const top = row.autoReason === HELD_REASON ? topScore(row) : null;
        return top ? t('autoHeld', { label: top.label, pct: top.pct, time: when(row.createdAt) }) : t('waitingSince', { time: when(row.createdAt) });
      }
      if (st.tab === 'approved') return t(row.checkedBy === 'mac' ? 'macApproved' : 'approvedAt', { time: when(row.reviewedAt || row.createdAt) });
      if (row.removedBy === 'automatic') {
        if (row.checkedBy === 'mac') return t('macRejected');
        if (row.autoReason === 'processing_failed') return t('autoFailed');
        const top = topScore(row);
        if ((row.autoReason === 'adult_or_sexual_content' || row.autoReason === HELD_REASON) && top) return t('autoAdult', top);
        return t('autoOther');
      }
      return t(row.removedBy === 'moderator' ? 'byModerator' : 'byNobody');
    }
    function photoBody(row) {
      const bits = [];
      bits.push('<p class="smr-verdict">' + esc(verdict(row)) + '</p>');
      if (st.tab !== 'pending' && row.checkedBy === 'mac' && row.workerNote) bits.push('<p class="smr-line">' + esc(t('macNote', { note: row.workerNote })) + '</p>');
      if (st.tab === 'rejected' && row.reviewerNote && !/^auto:/.test(row.reviewerNote) && row.removedBy !== 'automatic') bits.push('<p class="smr-line">' + esc(t('reasonNote', { note: row.reviewerNote })) + '</p>');
      const place = [messages.en['type_' + row.type] ? t('type_' + row.type) : '', [row.city, row.district].filter(Boolean).join('')].filter(Boolean).join('・');
      if (row.recordRemoved) bits.push('<p class="smr-line is-warn">' + esc(t('recordRemoved')) + '</p>');
      else if (!row.attached) bits.push('<p class="smr-line">' + esc(t('notAttached')) + '</p>');
      else if (place) bits.push('<p class="smr-line">' + esc(place) + '</p>');
      if (row.description) bits.push('<p class="smr-desc">' + esc(row.description) + '</p>');
      if (row.imageDeleted) bits.push('<p class="smr-line is-warn">' + esc(t('imageDeleted')) + '</p>');
      else if (row.deletionAt) bits.push('<p class="smr-line' + (Date.parse(row.deletionAt) - Date.now() < SOON_MS ? ' is-warn' : '') + '">' + esc(t('deletesAt', { time: when(row.deletionAt) })) + '</p>');
      if (openAppeal(row)) bits.push('<p class="smr-appeal">' + esc(row.appeal.message ? t('appeal', { text: row.appeal.message }) : t('appealPlain')) + '</p>');
      if (row.openReports) bits.push('<p class="smr-line is-warn">' + esc(t('openReports', { n: row.openReports })) + '</p>');
      return bits.join('');
    }
    function reportBody(row) {
      return '<p class="smr-verdict">' + esc(t('reportLine', { why: t('why_' + (messages.en['why_' + row.reason] ? row.reason : 'other')), target: t('target_' + (row.targetType || 'animal')) })) + '</p>' +
        (row.details ? '<p class="smr-appeal">' + esc(row.details) + '</p>' : '') +
        (row.summary ? '<p class="smr-desc">' + esc(row.summary) + '</p>' : '') +
        '<p class="smr-line' + (row.overdue ? ' is-warn' : '') + '">' + esc(t('reportTimes', { created: when(row.createdAt), due: when(row.dueAt) })) + (row.overdue ? '・' + esc(t('overdue')) : '') + '</p>' +
        (row.removed ? '<p class="smr-line">' + esc(t('contentRemoved')) + '</p>' : '') + (row.authorBanned ? '<p class="smr-line">' + esc(t('authorBanned')) + '</p>' : '');
    }
    function button(row, action, primary) {
      const stop = blocker(row, action), busy = st.busy.has(row.id) || !!st.bulk;
      return '<button type="button" class="btn smr-btn' + (primary ? ' is-primary' : '') + '" data-smr="act" data-action="' + action + '" data-id="' + esc(row.id) + '"' +
        (stop || busy ? ' disabled' : '') + (stop ? ' title="' + esc(t(stop)) + '"' : '') + '>' + esc(t(action === 'appealReject' ? 'keepRejected' : action === 'restore' && openAppeal(row) ? 'acceptAppeal' : action)) + '</button>';
    }
    function actions(row) {
      if (st.reason && st.reason.id === row.id) {
        const r = st.reason;
        if (r.action === 'remove_and_ban' && r.note) {
          return '<div class="smr-acts"><button type="button" class="btn smr-btn is-danger" data-smr="ban" data-id="' + esc(row.id) + '">' + esc(t('confirmBan')) + '</button><button type="button" class="btn smr-btn" data-smr="cancel" data-id="' + esc(row.id) + '">' + esc(t('cancel')) + '</button></div>';
        }
        // A report is decided with the report's own reasons, the reported one first.
        const reasons = st.tab === 'reports' ? ['why_' + (messages.en['why_' + row.reason] ? row.reason : 'other')].concat(REPORT_REASONS) : PHOTO_REASONS;
        return '<div class="smr-why" role="group" aria-label="' + esc(t('pickReason')) + '"><span>' + esc(t('pickReason')) + '</span>' +
          reasons.filter((k, i, all) => all.indexOf(k) === i).map(k => '<button type="button" class="smr-chip" data-smr="why" data-id="' + esc(row.id) + '" data-note="' + esc(t(k)) + '">' + esc(t(k)) + '</button>').join('') +
          '<button type="button" class="smr-chip is-plain" data-smr="cancel" data-id="' + esc(row.id) + '">' + esc(t('cancel')) + '</button></div>';
      }
      const list = st.tab === 'reports' ? [['dismiss', true], ['remove'], ['remove_and_ban']]
        : st.tab === 'pending' ? [['approve', true], ['reject']]
          : st.tab === 'approved' ? [['hide']]
            : openAppeal(row) ? [['restore', true], ['appealReject']] : [['restore', true]];
      return '<div class="smr-acts">' + list.map(a => button(row, a[0], a[1])).join('') + '</div>';
    }
    function messageHtml(row) {
      const m = st.msg.get(row.id);
      return m ? '<p class="smr-msg is-' + m.kind + '" role="status">' + esc(m.text) + '</p>' : '';
    }
    function photoHtml(row) {
      const state = st.img.get(row.id), selectable = (st.tab === 'rejected' || st.tab === 'pending');
      const pickAction = st.tab === 'pending' ? 'approve' : 'restore';
      const pic = !row.thumb || state === 'broken' ? '<span class="smr-broken">' + esc(t('broken')) + '</span>'
        : '<img data-smr-img data-id="' + esc(row.id) + '" src="' + esc(row.thumb) + '" alt="" decoding="async">';
      return '<li class="smr-item' + (st.busy.has(row.id) ? ' is-busy' : '') + '" data-id="' + esc(row.id) + '"><article class="smr-card">' +
        '<div class="smr-ph"><button type="button" class="smr-open" data-smr="open" data-id="' + esc(row.id) + '" aria-label="' + esc(t('zoom')) + '">' + pic + '</button>' +
        (selectable ? '<label class="smr-pick"><input type="checkbox" data-smr="pick" data-id="' + esc(row.id) + '"' + (st.selected.has(row.id) ? ' checked' : '') +
          (actionable(row, pickAction) && !st.bulk ? '' : ' disabled') + '><span class="smr-sr">' + esc(t('pick')) + '</span></label>' : '') + '</div>' +
        '<div class="smr-body">' + photoBody(row) + messageHtml(row) + actions(row) + '</div></article></li>';
    }
    function reportHtml(row) {
      return '<li class="smr-item' + (st.busy.has(row.id) ? ' is-busy' : '') + '" data-id="' + esc(row.id) + '"><article class="smr-card">' +
        (row.image ? '<div class="smr-ph"><span class="smr-open"><img src="' + esc(row.image) + '" alt="" decoding="async"></span></div>' : '') +
        '<div class="smr-body">' + reportBody(row) + messageHtml(row) + actions(row) + '</div></article></li>';
    }
    function nextStep() {
      const c = st.counts || {}, r = st.reportCounts || {}, out = [];
      const open = (Number.isSafeInteger(r.open) ? r.open : 0) + (Number.isSafeInteger(r.reviewing) ? r.reviewing : 0);
      if (c.waiting > 0) out.push(t('nextWaiting', { n: num(c.waiting) }));
      if (open > 0) out.push(t('nextReports', { n: num(open) }));
      if (open > 0 && r.overdue > 0) out.push(t('nextOverdue', { n: num(r.overdue) }));
      if (!out.length && st.counts && st.reportCounts) out.push(t(c.rejected > 0 ? 'nextNoneRejected' : 'nextNone'));
      // Chinese and Japanese sentences follow each other with no space; English and Korean ones with one.
      const gap = /^(zh|ja)/.test(language()) ? '' : ' ';
      return out.length ? '<p class="note smr-next">' + out.map(esc).join(gap) + '</p>' : '';
    }
    function tabCount(tab) {
      if (tab === 'reports') { const r = st.reportCounts; return r && Number.isSafeInteger(r.open) && Number.isSafeInteger(r.reviewing) ? num(r.open + r.reviewing) : t('unknown'); }
      const c = st.counts;
      return c ? num(c[tab === 'pending' ? 'waiting' : tab]) : t('unknown');
    }
    function statusHtml() {
      if (st.state === 'signedOut') return '<p class="note smr-stop">' + esc(t('signedOut')) + ' <a class="btn is-primary" href="' + LOGIN + '">' + esc(t('signIn')) + '</a></p>';
      if (STOPS.includes(st.state)) return '<p class="note smr-stop">' + esc(t(st.state)) + '</p>';
      if (st.state === 'retrying') return '<p class="note smr-wait" role="status">' + esc(t('rereading')) + '</p>';
      if (st.state === 'loading' && !st.rows.length) return '<p class="empty" role="status">' + esc(t('loading')) + '</p>';
      return '';
    }
    function listHtml() {
      if (STOPS.includes(st.state)) return '';
      if (st.state === 'loading' && !st.rows.length) return '';
      let out = '';
      if (st.tab === 'pending' && st.counts && st.counts.unattached > 0) out += '<p class="hint smr-hint">' + esc(t('unattached', { n: num(st.counts.unattached) })) + '</p>';
      if (st.tab === 'rejected' && st.rows.length) out += '<p class="hint smr-hint">' + esc(t('hintRejected')) + '</p>';
      if (st.tab === 'reports' && st.reportCounts && st.reportCounts.resolved > 0) out += '<p class="hint smr-hint">' + esc(t('resolved', { n: num(st.reportCounts.resolved) })) + '</p>';
      if (!st.rows.length) return out + (st.state === 'ready' ? '<p class="empty">' + esc(t('empty_' + st.tab)) + '</p>' : '');
      let bar = '';
      if (st.tab === 'rejected' || st.tab === 'pending') {
        const action = st.tab === 'pending' ? 'approve' : 'restore', n = st.rows.filter(row => st.selected.has(row.id)).length;
        out += '<div class="smr-tools"><button type="button" class="btn smr-btn" data-smr="all"' + (st.bulk ? ' disabled' : '') + '>' + esc(t('selectAll')) + '</button></div>';
        // Under the photos, kept in sight at the bottom while scrolling: picking a photo moves no photo.
        if (n || st.bulk) {
          bar = '<div class="smr-bulk" role="status">' + (st.bulk ? '<span>' + esc(t('bulkRunning', { i: st.bulk.at, n: st.bulk.total })) + '</span>'
            : '<span>' + esc(t('selected', { n })) + '</span><button type="button" class="btn smr-btn is-primary" data-smr="bulk" data-action="' + action + '">' + esc(t('bulk_' + action, { n })) + '</button>' +
              '<button type="button" class="btn smr-btn" data-smr="none">' + esc(t('selectNone')) + '</button>') + '</div>';
        }
      }
      out += '<ul class="smr-grid">' + st.rows.map(st.tab === 'reports' ? reportHtml : photoHtml).join('') + '</ul>' + bar;
      if (st.hasNext) out += '<div class="smr-more" data-smr-more><button type="button" class="btn smr-btn" data-smr="more"' + (st.loadingMore ? ' disabled' : '') + '>' + esc(st.loadingMore ? t('loading') : t('more')) + '</button></div>';
      else if (st.tab !== 'reports') out += '<p class="hint smr-hint">' + esc(t('end')) + '</p>';
      return out;
    }
    // The selector of the focused control, so the same control has the focus after a redraw.
    function focusedIn(root, withId) {
      const a = document.activeElement;
      if (!a || !root.contains(a) || !a.dataset || !a.dataset.smr) return null;
      return '[data-smr="' + a.dataset.smr + '"]' + (withId && a.dataset.id ? '[data-id="' + a.dataset.id + '"]' : '') + (a.dataset.tab ? '[data-tab="' + a.dataset.tab + '"]' : '') +
        (a.dataset.action ? '[data-action="' + a.dataset.action + '"]' : '') + ':not(:disabled)';
    }
    function paint() {
      if (!alive()) { if (st.box !== null) closeBox(); return; }
      const keep = focusedIn(host, true);
      // A redraw moves the focus only if it was in the panel or nowhere: an answer that comes late never pulls it back from elsewhere.
      const was = document.activeElement, ours = !was || was === document.body || !was.isConnected || host.contains(was);
      // Photos already on the page are moved into the new page as they are, so a redraw never loads them again.
      const loaded = new Map();
      host.querySelectorAll('img[data-smr-img]').forEach(img => loaded.set(img.dataset.id, img));
      host.innerHTML = '<section class="card smr" aria-labelledby="smr-title"><header class="card-h"><div class="card-t"><h2 id="smr-title" tabindex="-1">' + esc(t('title')) + '</h2><p class="sub">' + esc(t('subtitle')) + '</p></div></header>' +
        nextStep() +
        '<div class="smr-tabs" role="group" aria-label="' + esc(t('title')) + '">' + TABS.map(tab => '<button type="button" data-smr="tab" data-tab="' + tab + '" aria-pressed="' + (st.tab === tab) + '"' + (st.bulk ? ' disabled' : '') + '><span>' + esc(t('tab_' + tab)) + '</span><b>' + esc(tabCount(tab)) + '</b></button>').join('') + '</div>' +
        '<p class="smr-notice" role="status" aria-live="polite">' + esc(st.notice) + '</p>' + statusHtml() + listHtml() + '</section>';
      host.querySelectorAll('img[data-smr-img]').forEach(img => { const old = loaded.get(img.dataset.id); if (old && old.src === img.src) img.replaceWith(old); });
      const target = ours && ((focusAfter && host.querySelector(focusAfter)) || (keep && host.querySelector(keep)));
      focusAfter = null;
      if (target && st.box === null) target.focus({ preventScroll: true });
      if (io) { io.disconnect(); const more = host.querySelector('[data-smr-more]'); if (more) io.observe(more); }
      if (st.box !== null) paintBox();
    }
    // A photo that has just loaded (or failed to): only its own card changes.
    function refreshCard(id) {
      const row = rowOf(id);
      if (!row) return;
      host.querySelectorAll('[data-smr="act"][data-id="' + id + '"]').forEach(b => {
        const stop = blocker(row, b.dataset.action);
        b.disabled = !!stop || st.busy.has(id) || !!st.bulk;
        if (stop) b.title = t(stop); else b.removeAttribute('title');
      });
      const pick = host.querySelector('[data-smr="pick"][data-id="' + id + '"]');
      if (pick) pick.disabled = !actionable(row, st.tab === 'pending' ? 'approve' : 'restore') || !!st.bulk;
      if (st.img.get(id) === 'broken') {
        const img = host.querySelector('img[data-smr-img][data-id="' + id + '"]');
        if (img) img.outerHTML = '<span class="smr-broken">' + esc(t('broken')) + '</span>';
      }
      if (st.box !== null && st.rows[st.box] === row) paintBox();
    }

    // ---- the larger view: opens over the page, the browser's back button closes it ----
    function openBox(index) {
      if (index < 0 || index >= st.rows.length || st.box !== null) return;
      st.box = index;
      shownId = null;
      history.pushState({ smrBox: true }, '');
      document.documentElement.classList.add('smr-locked');
      box.hidden = false;
      paintBox();
      const close = box.querySelector('[data-smr="close"]');
      if (close) close.focus();
    }
    function paintBox() {
      const row = st.rows[st.box];
      if (!row) return closeBox();
      const same = shownId === row.id, state = st.img.get(row.id), keep = focusedIn(box, false);
      shownId = row.id;
      // Counted against the whole tab, as its count says, not only the photos read so far.
      const total = st.counts ? st.counts[st.tab === 'pending' ? 'waiting' : st.tab] : null;
      const nth = t('nth', { i: num(st.box + 1), n: num(Number.isSafeInteger(total) && total >= st.rows.length ? total : st.rows.length) });
      box.setAttribute('aria-label', t('title') + '：' + nth);
      box.innerHTML ='<div class="smr-box-in"><div class="smr-box-bar"><span>' + esc(nth) + '</span>' +
        '<button type="button" class="btn smr-btn" data-smr="prev"' + (st.box > 0 ? '' : ' disabled') + '>' + esc(t('prev')) + '</button>' +
        '<button type="button" class="btn smr-btn" data-smr="next"' + (st.box < st.rows.length - 1 || st.hasNext ? '' : ' disabled') + '>' + esc(t('next')) + '</button>' +
        '<button type="button" class="btn smr-btn" data-smr="close">' + esc(t('close')) + '</button>' +
        (st.boxNote && st.boxNote.id === row.id ? '<p class="smr-box-note" role="status">' + esc(t(st.boxNote.key)) + '</p>' : '') + '</div>' +
        '<div class="smr-box-ph">' + (row.image && state !== 'broken' ? '<img src="' + esc(row.image) + '" alt="">' : '<span class="smr-broken">' + esc(t('broken')) + '</span>') + '</div>' +
        '<div class="smr-box-info">' + (st.tab === 'reports' ? reportBody(row) : photoBody(row)) + messageHtml(row) + actions(row) + '</div></div>';
      // Focus stays on the same control while the same photo is shown, and on 上一張／下一張 when moving; the reasons go
      // first once picked. A photo that has just replaced a decided one gets the dialog itself, so no key decides it.
      const f = (keep && (same || keep.indexOf('"act"') < 0) && box.querySelector(keep)) || (same && box.querySelector('[data-smr="why"]')) || box;
      if (f !== document.activeElement) f.focus({ preventScroll: true });
    }
    // `popped`: the browser's back button already took the history entry openBox added; otherwise it is taken back here,
    // so that the next 返回 goes where it went before the photo was opened.
    function closeBox(popped) {
      if (st.box === null) return;
      const row = st.rows[st.box];
      st.box = null;
      st.boxNote = null;
      shownId = null;
      box.hidden = true;
      box.innerHTML = '';
      document.documentElement.classList.remove('smr-locked');
      if (!popped && history.state && history.state.smrBox) history.back();
      const back = row && host.querySelector('[data-smr="open"][data-id="' + row.id + '"]');
      const target = back || host.querySelector('#smr-title');
      if (target) target.focus({ preventScroll: true });
    }
    const onPop = () => closeBox(true);
    // 下一張 after the last photo read so far reads the next batch first.
    async function move(step) {
      const i = st.box + step;
      if (st.box === null || i < 0) return;
      if (i >= st.rows.length) {
        if (!st.hasNext) return;
        await load(true);
        if (st.box === null || i >= st.rows.length) return;
      }
      st.box = i;
      st.boxNote = null;
      paintBox();
    }

    // ---- events ----
    function onClick(e) {
      const b = e.target.closest('[data-smr]');
      if (!b || b.disabled) return;
      touch();
      // The second press of a double click decides nothing: what is under the pointer may have just changed (the reasons
      // open where 不通過 was; a decided card's place is taken by the next one).
      if (e.detail > 1 && DECIDING.includes(b.dataset.smr)) return;
      const row = b.dataset.id ? rowOf(b.dataset.id) : null;
      switch (b.dataset.smr) {
        case 'tab': return switchTab(b.dataset.tab);
        case 'open': return row && st.tab !== 'reports' ? openBox(st.rows.indexOf(row)) : undefined;
        case 'act': return act(row, b.dataset.action);
        case 'why': return why(row, b.dataset.note);
        case 'ban': return row && st.reason && st.reason.note ? decide(row, 'remove_and_ban', st.reason.note) : undefined;
        case 'cancel': st.reason = null; focusAfter = row ? '[data-smr="act"][data-id="' + row.id + '"]' : null; return paint();
        case 'all': st.rows.forEach(r => { if (actionable(r, st.tab === 'pending' ? 'approve' : 'restore')) st.selected.add(r.id); }); return paint();
        case 'none': st.selected.clear(); focusAfter = '[data-smr="all"]'; return paint();
        case 'bulk': return bulk(b.dataset.action);
        case 'more': return load(true);
        case 'close': return closeBox();
        case 'prev': return move(-1);
        case 'next': return move(1);
      }
    }
    function onChange(e) {
      const input = e.target;
      if (!input.dataset || input.dataset.smr !== 'pick') return;
      touch();
      if (input.checked) st.selected.add(input.dataset.id); else st.selected.delete(input.dataset.id);
      focusAfter = '[data-smr="pick"][data-id="' + input.dataset.id + '"]';
      paint();
    }
    // Images: a photo that loads can be approved; one that does not says so, here and in the larger view.
    function onImage(e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-smr-img')) return;
      const id = img.dataset.id, ok = e.type === 'load' && img.naturalWidth > 0;
      if (st.img.get(id) === (ok ? 'ok' : 'broken')) return;
      st.img.set(id, ok ? 'ok' : 'broken');
      refreshCard(id);
    }
    // A key held down presses a button once: its repeats decide nothing.
    function heldKey(e) {
      const b = e.target && e.target.closest ? e.target.closest('[data-smr]') : null;
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && b && DECIDING.includes(b.dataset.smr)) { e.preventDefault(); return true; }
      return false;
    }
    function onHostKey(e) { touch(); heldKey(e); }
    // Keys in the larger view stay there: the hub's own shortcuts do not run behind it, and Tab goes round its controls.
    function onBoxKey(e) {
      e.stopPropagation();
      touch();
      if (heldKey(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); closeBox(); } else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); move(1); } else if (e.key === 'Tab') {
        const list = Array.from(box.querySelectorAll('button:not(:disabled)'));
        const first = list[0], last = list[list.length - 1], at = document.activeElement;
        if (!list.length) e.preventDefault();
        else if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    }
    host.addEventListener('click', onClick);
    host.addEventListener('change', onChange);
    host.addEventListener('load', onImage, true);
    host.addEventListener('error', onImage, true);
    host.addEventListener('pointerdown', touch);
    host.addEventListener('keydown', onHostKey);
    box.addEventListener('click', e => { if (e.target === box) closeBox(); else onClick(e); });
    box.addEventListener('keydown', onBoxKey);
    window.addEventListener('popstate', onPop);
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(entries => { if (entries.some(en => en.isIntersecting) && st.hasNext && !st.loadingMore && st.state === 'ready' && !st.bulk) load(true); }, { rootMargin: '600px 0px' });
    }

    function reviewing() {
      return alive() && (st.box !== null || st.selected.size > 0 || !!st.bulk || !!st.reason || st.busy.size > 0 || Date.now() - st.touched < TOUCH_MS);
    }
    function destroy() {
      clearTimeout(st.timer);
      if (io) io.disconnect();
      closeBox();
      window.removeEventListener('popstate', onPop);
      box.remove();
      if (current === self) current = null;
    }
    self.gone = () => !host.isConnected;
    start();
    return self;
  }

  // The hub redraws its pages in the background; it holds off while a review here is going on. A panel whose page was
  // left is let go here.
  function reviewing() {
    if (current && current.gone()) current.destroy();
    return !!(current && current.reviewing());
  }
  window.HubStrayMapReview = { mount, reviewing, messages, language };
})();
