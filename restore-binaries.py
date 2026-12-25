#!/usr/bin/env python3
import json,base64,hashlib,glob,os
for f in sorted(glob.glob("binary-chunks/chunk-*.json")):
 for e in json.load(open(f)):
  data=base64.b64decode(e["b64"]); assert hashlib.sha256(data).hexdigest()==e["sha256"], e["path"]
  os.makedirs(os.path.dirname(e["path"]) or ".",exist_ok=True); open(e["path"],"wb").write(data); print("restored",e["path"])
