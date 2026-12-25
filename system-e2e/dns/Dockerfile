FROM alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab
RUN apk add --no-cache dnsmasq
COPY system-e2e/dns/dnsmasq.conf /etc/dnsmasq.conf
ENTRYPOINT ["dnsmasq", "--conf-file=/etc/dnsmasq.conf"]
