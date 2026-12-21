'use strict';
// مهلة الموافقة في شغل الخلفية.
//
// الشغل اللي في الخلفية بيسأل صاحبه من عملية تانية، ورسايله بتتفرّغ كل ٦٠
// ثانية (دورة العامل). مهلة ٣ دقايق معناها ٣ فرص بس، والطلب بيموت قبل ما
// صاحبه يلحق يشوفه — وده اللي خلّى طلبات الموافقة في الشغل تختفي من غيره.
// ١٠ دقايق = عشر فرص. الشات مش داخل في الحساب ده: مهلة الشات زي ما هي
// (APPROVAL_TIMEOUT_SEC).
const JOB_APPROVAL_TIMEOUT_SEC = 600;

function jobApprovals(approvals, seconds = JOB_APPROVAL_TIMEOUT_SEC) {
  return {
    ...approvals,
    request: (args) => approvals.request({ ...(args || {}), timeoutSec: seconds })
  };
}

module.exports = { jobApprovals, JOB_APPROVAL_TIMEOUT_SEC };
