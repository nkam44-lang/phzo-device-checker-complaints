// Drop-down lists. Keep these in step with the lists at the top of web/index.html.
module.exports = {
  categories: [
    ['reg_how', 'How to register or verify my device'],
    ['genuine_flagged', 'Genuine device flagged as unregistered'],
    ['imei_mismatch', 'IMEI on phone differs from box or receipt'],
    ['dual_imei', 'Only one IMEI of a dual-SIM phone verified'],
    ['imported', 'Device bought abroad or imported'],
    ['checker_error', 'Device checker not working or no reply'],
    ['blocked', 'Device blocked or blacklisted after notice'],
    ['fake_notice', 'Not sure the SMS notice is genuine'],
    ['lost_stolen', 'Lost or stolen device'],
    ['other', 'Other']
  ],
  resolutions: [
    ['advised', 'Advised on registration or verification steps'],
    ['verified', 'Device checked and found compliant'],
    ['referred_operator', 'Referred to the network operator'],
    ['referred_hq', 'Escalated to NCC headquarters'],
    ['duplicate', 'Duplicate of another complaint'],
    ['no_response', 'No response from complainant'],
    ['other', 'Other']
  ],
  operators: [['mtn', 'MTN'], ['airtel', 'Airtel'], ['glo', 'Glo'], ['9mobile', '9mobile'], ['other', 'Other or unknown']],
  states: ['Rivers', 'Bayelsa', 'Delta', 'Akwa Ibom', 'Cross River', 'Edo', 'Other'],
  channels: ['email', 'sms', 'walk_in', 'phone', 'letter', 'social'],
  priorities: ['low', 'normal', 'high'],
  statuses: ['open', 'in_progress', 'escalated', 'resolved', 'closed']
};
