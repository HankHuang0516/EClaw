#!/bin/sh
set -eu
# The check and tests are one invocation so no test starts on an unverified disk.
/Users/hank/.local/bin/project-storage check --required-gib 0.5
python3 - <<'PY'
import os, plistlib, subprocess
root='/Volumes/ProjectsData'
physical='/Volumes/codex_2T'
image='/Volumes/codex_2T/codex_project/ProjectsData.sparsebundle'
def info(path):
    return plistlib.loads(subprocess.check_output(['diskutil','info','-plist',path]))
assert info(physical).get('VolumeUUID') == '4E209AF2-AF33-3CF7-8F47-54D26FE14F19', 'physical disk UUID mismatch'
assert info(root).get('VolumeUUID') == '5D6194D4-49EB-43E3-A005-D2473D1B57B4', 'ProjectsData UUID mismatch'
images=plistlib.loads(subprocess.check_output(['hdiutil','info','-plist']))['images']
assert any(i.get('image-path') == image and any(e.get('mount-point') == root for e in i.get('system-entities',[])) for i in images), 'ProjectsData image mismatch'
v=os.statvfs('/')
free=v.f_bavail*v.f_frsize/(1024**3)
# Tests launch one headless Chrome and create no persistent build. Additional budget 0.5 GiB.
assert free >= 20.5, 'less than 20 GiB reserve plus 0.5 GiB test budget'
print('Storage identity PASS; system free %.2f GiB; test budget 0.5 GiB; reserve 20 GiB' % free, flush=True)
PY
NODE_PATH=${NODE_PATH:-/Users/hank/Desktop/Project/EClaw/backend/node_modules} node --test --test-concurrency=1 backend/tests/stray-map-i18n/verify.cjs backend/tests/stray-map-i18n/pages.cjs
