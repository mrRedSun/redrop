#!/usr/bin/env bash
# Generates the throwaway TLS material for the "proxy" profile into OUT_DIR:
#
#   ca.crt     root CA the runner's CLI, Node and Chromium and the server trust
#   tls.crt    leaf certificate (the CA's certificate follows it in the chain)
#   tls.key    the leaf's private key, for Caddy
#
# The CA's key is deleted once the leaf is signed, so nothing can mint more
# certificates later. Names and key types are fixed; the keys themselves are
# new on every run. Nothing here is a secret worth keeping: the files live in
# a temporary directory that run.sh removes.
#
#   system-e2e/certs/gen.sh OUT_DIR
set -euo pipefail
OUT=${1:?usage: gen.sh OUT_DIR}
mkdir -p "$OUT"
cd "$OUT"

# Every host the profile serves over HTTPS. *.usercontent.test is one label
# deep, which is all redrop uses (<slug>.usercontent.test).
SANS='DNS:app.redrop.test,DNS:oidc.redrop.test,DNS:releases.redrop.test,DNS:usercontent.test,DNS:*.usercontent.test'

openssl ecparam -name prime256v1 -genkey -noout -out ca.key
openssl req -x509 -new -key ca.key -sha256 -days 2 \
  -subj '/O=redrop system e2e/CN=redrop system e2e root CA' \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -out ca.crt

openssl ecparam -name prime256v1 -genkey -noout -out leaf.key
openssl pkcs8 -topk8 -nocrypt -in leaf.key -out tls.key
openssl req -new -key tls.key -subj '/O=redrop system e2e/CN=app.redrop.test' -out leaf.csr
printf '%s\n' \
  'basicConstraints=critical,CA:FALSE' \
  'keyUsage=critical,digitalSignature' \
  'extendedKeyUsage=serverAuth' \
  'subjectKeyIdentifier=hash' \
  'authorityKeyIdentifier=keyid' \
  "subjectAltName=$SANS" >leaf.ext
openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -sha256 -days 2 \
  -extfile leaf.ext -out leaf.crt 2>/dev/null
cat leaf.crt ca.crt >tls.crt

# The chain must verify for the names the suite uses before anything starts.
for host in app.redrop.test oidc.redrop.test releases.redrop.test usercontent.test some-slug.usercontent.test; do
  openssl verify -CAfile ca.crt -verify_hostname "$host" leaf.crt >/dev/null
done

rm -f ca.key leaf.key leaf.csr leaf.ext leaf.crt ca.srl
# Read by Caddy (root), the server (65532) and the runner (65532).
chmod 644 ca.crt tls.crt tls.key
printf 'certificates written to %s\n' "$OUT"
