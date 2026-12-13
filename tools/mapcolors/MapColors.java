// Prints the in-game map color of every palette block, by asking the game's own code (Minecraft Java
// server jar, unobfuscated since 26.1): BlockState.getMapColor -> MapColor id, and
// MapColor.calculateARGBColor(Brightness) for the shades. Only numbers come out.
// usage: see tools/mapcolors/build.sh (java MapColors <ids.txt> <out.json>)
import java.nio.file.*;
import java.util.*;
import net.minecraft.SharedConstants;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.level.material.MapColor;

public class MapColors {
  @SuppressWarnings({"unchecked", "rawtypes"})
  static BlockState with(BlockState s, String k, String v) {
    Property p = s.getBlock().getStateDefinition().getProperty(k);
    if (p == null) throw new RuntimeException("no property " + k);
    return s.setValue(p, (Comparable) p.getValue(v).orElseThrow());
  }
  public static void main(String[] a) throws Exception {
    SharedConstants.tryDetectVersion();
    Bootstrap.bootStrap();
    StringBuilder o = new StringBuilder("{\"colors\":[");
    MapColor.Brightness[] br = MapColor.Brightness.values();
    for (int id = 0; id < 64; id++) {
      MapColor c = MapColor.byId(id);
      if (id > 0 && c == MapColor.NONE) break;
      o.append(id == 0 ? "" : ",").append("[").append(c.id).append(",").append(c.col);
      for (MapColor.Brightness b : br) o.append(",").append(c.calculateARGBColor(b) & 0xffffff);
      o.append("]");
    }
    o.append("],\"brightness\":[");
    for (int i = 0; i < br.length; i++) o.append(i == 0 ? "" : ",").append("[\"").append(br[i].name()).append("\",").append(br[i].id).append(",").append(br[i].modifier).append("]");
    o.append("],\"blocks\":{");
    boolean first = true;
    for (String line : Files.readAllLines(Path.of(a[0]))) { // "<id> [k=v,k=v]"
      if (line.isBlank()) continue;
      String[] f = line.trim().split(" ");
      var block = BuiltInRegistries.BLOCK.getValue(Identifier.withDefaultNamespace(f[0]));
      if (block == null || !BuiltInRegistries.BLOCK.getKey(block).getPath().equals(f[0])) throw new RuntimeException("unknown block " + f[0]);
      BlockState s = block.defaultBlockState();
      if (f.length > 1) for (String kv : f[1].split(",")) { String[] p = kv.split("="); s = with(s, p[0], p[1]); }
      MapColor c = s.getMapColor(EmptyBlockGetter.INSTANCE, BlockPos.ZERO);
      o.append(first ? "" : ",").append("\"").append(f[0]).append("\":").append(c.id);
      first = false;
    }
    o.append("}}");
    Files.writeString(Path.of(a[1]), o.toString() + "\n");
  }
}
