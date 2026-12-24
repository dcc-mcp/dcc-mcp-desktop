"""Start one disposable Maya service for a local gateway integration check."""
import maya.standalone

maya.standalone.initialize(name="python")

from dcc_mcp_maya.maya_bootstrap import main  # noqa: E402

main()
