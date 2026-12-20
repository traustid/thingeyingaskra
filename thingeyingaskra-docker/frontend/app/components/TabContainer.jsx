import { useEffect, useState } from "react";
import _ from 'underscore';
import Panel from "./Panel";
import { NavLink, useParams } from "react-router";

function TabContainer(props) {
	const { personId, selectedTab } = useParams();

	return <div>
		<div className="flex pl-2">
			{
				props.tabs.map((tab, index) => <NavLink key={index}
					to={'/einstaklingar/'+personId+'/'+tab.tabName}
					replace={true}
					preventScrollReset={true}
					className={'cursor-pointer px-5 py-2'+(tab.hidden ? ' hidden' : ' block')+(tab.tabName == (selectedTab || 'buseta') ? '  border-b border-b-orange-400 border-b-2' : '')} 
				>
					{tab.title}
				</NavLink>)
			}
		</div>
		{
			props.tabs.map((tab, index) => <Panel key={index} className={(tab.hidden ? ' hidden' : ' block')+(tab.tabName == (selectedTab || 'buseta') ? ' opacity-100 mb-4 p-6 ' : ' !mb-0 !p-0 opacity-0 !border-none h-0 pointer-events-none')}>
				{tab.element}
			</Panel>)
		}
	</div>
}

export default TabContainer;