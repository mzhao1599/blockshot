# UDP relay run inside the Bedrock server's container with the image's own perl (no other tools):
# Docker Desktop's UDP port forwarding reaches a plain IPv4 socket but not the server's dual-stack socket
# (measured 2026-12-13: no RakNet ping reply from the host, a reply from inside the container), so the test bot
# talks to this relay on <listen port> and it forwards each client to 127.0.0.1:<server port> and back.
# usage: perl udp_relay.pl <listen port> <server port>
use strict; use IO::Socket::INET; use IO::Select;
my ($lp, $sp) = @ARGV;
my $l = IO::Socket::INET->new(LocalPort => $lp, Proto => 'udp') or die "listen: $!";
my $sel = IO::Select->new($l); my (%up, %back);
$| = 1; print "relay $lp -> $sp\n";
while (1) {
  for my $s ($sel->can_read) {
    my $buf; my $from = $s->recv($buf, 65535);
    if ($s == $l) {
      my $u = $up{$from} //= do { my $n = IO::Socket::INET->new(PeerAddr => '127.0.0.1', PeerPort => $sp, Proto => 'udp') or die "up: $!"; $back{$n} = $from; $sel->add($n); $n };
      $u->send($buf);
    } else { $l->send($buf, 0, $back{$s}); }
  }
}
